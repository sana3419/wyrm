import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { startMockProvider } = await import('./mock-provider.mjs')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-chat-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-chat-proj-'))
fs.writeFileSync(path.join(proj, 'a.txt'), 'file-content\n')
const mock = await startMockProvider({})
process.env.WYRM_HOME = home; process.env.PORT = '4392'; process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗', n, x) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:4392/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) throw new Error(j.payload?.error); return j.payload
}
const getState = async () => (await (await fetch('http://127.0.0.1:4392/state')).json()).payload
async function waitIdle(sid, ms = 15000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const st = await getState()
    if (!st.busy.includes(sid)) return st.sessions.find((x) => x.id === sid)
    await new Promise((r) => setTimeout(r, 150))
  }
  return (await getState()).sessions.find((x) => x.id === sid)
}
await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise((r) => setTimeout(r, 900))
try {
  const prov = await api('provider_save', { id: 'mock', create: true, name: 'Mock', baseUrl: 'http://127.0.0.1:' + mock.port + '/v1', api: 'openai-completions', key: 'test-key', models: [{ id: 'mock-model', input: ['text', 'image'] }] })
  ok('供应商保存', !!prov.id)
  console.log('  [dbg] saved model input:', JSON.stringify(prov.models[0].input), 'sources:', JSON.stringify(prov.models[0].capabilitySources))
  console.log('— T01 普通聊天真实请求模型 —')
  const n0 = mock.requests.length
  const c1 = await api('create_and_prompt', { text: '你好', cwd: proj, environmentId: 'local', model: 'mock/mock-model', preferences: { permissionMode: 'full' } })
  const s1 = await waitIdle(c1.id)
  ok('模拟服务收到请求', mock.requests.length > n0, 'req=' + mock.requests.length)
  ok('回复保存展示', (s1.messages || []).some((m) => m.role === 'assistant' && /MOCK_REPLY/.test(m.text || '')), JSON.stringify((s1.messages || []).map(m => m.role)))

  console.log('— T02 图片附件真实传入视觉模型 —')
  const png = '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082'
  const att = await api('attachment_add', { name: 'i.png', mimeType: 'image/png', data: png, source: 'clipboard' })
  const n1 = mock.requests.length
  const c2 = await api('create_and_prompt', { text: '看图', cwd: proj, environmentId: 'local', model: 'mock/mock-model', attachments: [att.id], preferences: { permissionMode: 'full' } })
  await waitIdle(c2.id)
  const imgReq = mock.requests.slice(n1)[0]
  console.log('  [dbg] image request content:', JSON.stringify(imgReq?.messages?.map(m => Array.isArray(m.content) ? m.content.map(c => c.type) : typeof m.content)))
  ok('模型收到图片', mock.requests.slice(n1).some((r) => r.hasImage), JSON.stringify(mock.requests.slice(n1).map(r => r.hasImage)))

  console.log('— T03 文本附件进入上下文 —')
  const md = await api('attachment_add', { name: 'n.md', mimeType: 'text/markdown', data: Buffer.from('# ATTACH_TEXT_MARKER').toString('base64'), source: 'local' })
  const n2 = mock.requests.length
  const c3 = await api('create_and_prompt', { text: '读附件', cwd: proj, environmentId: 'local', model: 'mock/mock-model', attachments: [md.id], preferences: { permissionMode: 'full' } })
  await waitIdle(c3.id)
  const reqBody = JSON.stringify(mock.requests.slice(n2).map((r) => r.messages))
  ok('文本附件入上下文', reqBody.includes('ATTACH_TEXT_MARKER'), reqBody.slice(0, 80))

  console.log('— 工具调用真实请求 —')
  mock.setMode('tool')
  const n3 = mock.requests.length
  const c4 = await api('create_and_prompt', { text: '读 a.txt', cwd: proj, environmentId: 'local', model: 'mock/mock-model', preferences: { permissionMode: 'full' } })
  const s4 = await waitIdle(c4.id, 20000)
  ok('发起工具调用请求', mock.requests.length > n3)
  ok('工具结果回传模型', mock.requests.slice(n3).some((r) => r.hasToolResult), JSON.stringify(mock.requests.slice(n3).map(r => r.hasToolResult)))
  mock.setMode('text')
} catch (e) {
  fail++; console.log('  ✗ 异常:', e.stack || e.message)
} finally {
  await mock.close(); fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(proj, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)