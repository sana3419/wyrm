import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const net = await import('node:net')
const { startMockProvider } = await import('./mock-provider.mjs')
const mock = await startMockProvider({})
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-agent-presets-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-agent-presets-proj-'))
const port = await new Promise((resolve, reject) => {
  const server = net.createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => { const p = server.address().port; server.close(() => resolve(p)) })
})
process.env.WYRM_HOME = home; process.env.PORT = String(port); process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => { if (condition) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:' + port + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) throw Object.assign(Error(j.payload?.error || j.error), { code: j.payload?.code }); return j.payload
}
const state = async () => (await (await fetch('http://127.0.0.1:' + port + '/state')).json()).payload

await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise((r) => setTimeout(r, 900))
try {
  const presetsMod = await import(ROOT + 'packages/coding-agent/src/core/workbench/agent-presets.mjs')
  const { composePresetTask } = await import('@wyrm/agent-core/runtime')
  const initial = await state()
  ok('默认内置预设已写入 settings', (initial.settings.agentPresets || []).length === 3)
  const listed = await api('agent_preset_list')
  ok('预设列表 API 返回内置预设', listed.items.length === 3 && listed.items[0].id === 'code-reviewer')

  const created = await api('agent_preset_save', { preset: { name: '测试预设', description: '测试用', model: '', effort: 'high', permission: 'read', systemPrompt: '你是测试审查员。', outputFormat: '输出 path:line。', enabled: true } })
  ok('新建预设自动生成 id 与版本', !!created.id && created.version === 1)
  const updated = await api('agent_preset_save', { preset: { ...created, name: '测试预设 2' } })
  ok('更新预设递增版本', updated.version === 2 && updated.name === '测试预设 2')
  const duplicated = await api('agent_preset_duplicate', { id: created.id })
  ok('复制预设生成新 id', duplicated.id !== created.id && duplicated.name.includes('副本'))
  await api('agent_preset_save', { preset: { ...created, enabled: false } })
  let disabledResolved = false
  try { presetsMod.resolveAgentPreset({ agentPresets: [{ ...created, enabled: false }] }, created.id) } catch (e) { disabledResolved = e.code === 'PRESET_NOT_FOUND' }
  ok('停用预设不可解析', disabledResolved)
  await api('agent_preset_delete', { id: created.id })
  ok('删除预设后列表不含该项', !(await api('agent_preset_list')).items.some((p) => p.id === created.id))
  await api('agent_preset_delete', { id: 'code-reviewer' })
  await api('agent_preset_restore_builtin')
  ok('恢复内置预设', (await api('agent_preset_list')).items.some((p) => p.id === 'code-reviewer'))

  let invalidId = false
  try { await api('agent_preset_save', { preset: { id: 'Bad ID', name: '非法', systemPrompt: 'x' } }) } catch (e) { invalidId = e.code === 'INVALID_AGENT_PRESET' }
  ok('非法预设 id 被拒绝', invalidId)
  let invalidModel = false
  try { await api('agent_preset_save', { preset: { name: '非法模型', model: 'missing/model', systemPrompt: 'x' } }) } catch (e) { invalidModel = /模型不存在/.test(e.message) }
  ok('不存在的预设模型被拒绝', invalidModel)

  const preset = { id: 'p', name: 'P', version: 1, permission: 'read', model: 'm', effort: 'high', systemPrompt: 'SYS', outputFormat: 'OUT' }
  ok('权限钳制：父会话 read 覆盖预设 full', presetsMod.clampPresetPermission({ ...preset, permission: 'full' }, 'read', 'inherit') === 'read')
  ok('权限钳制：预设 read 限制用户 full', presetsMod.clampPresetPermission(preset, 'full', 'full') === 'read')
  ok('提示词拼接包含输出格式与任务', composePresetTask(preset, 'TASK').includes('OUT') && composePresetTask(preset, 'TASK').includes('TASK'))
  const snap = presetsMod.snapshotAgentPreset(preset, { model: 'm', effort: 'high', permission: 'read' })
  ok('预设快照包含版本与解析参数', snap.version === 1 && snap.model === 'm' && snap.permission === 'read')

  const createdSession = await api('create_and_prompt', { text: '/scan', cwd: proj, environmentId: 'local', model: '' })
  await new Promise((r) => setTimeout(r, 400))
  await api('start_child', { id: createdSession.id, task: '检查工作区', name: '预设子代理', permission: 'inherit', presetId: 'code-reviewer' })
  await new Promise((r) => setTimeout(r, 900))
  const afterStart = await state()
  const source = afterStart.sessions.find((x) => x.id === createdSession.id)
  const apiChild = source.children.find((c) => c.presetId === 'code-reviewer')
  ok('主会话 start_child 创建带预设快照的子代理', !!apiChild && apiChild.preset?.name === '代码审查员')

  await api('prompt', { id: createdSession.id, text: '/review --preset regression-checker 运行回归' })
  await new Promise((r) => setTimeout(r, 900))
  const afterSlash = await state()
  const source2 = afterSlash.sessions.find((x) => x.id === createdSession.id)
  const slashChild = source2.children.find((c) => c.presetId === 'regression-checker')
  ok('主会话斜杠命令可调用预设 Agent', !!slashChild && slashChild.preset?.name === '回归检查员')

  // 真实模型子 Agent：预设模型、角色系统提示词和只读权限必须同时生效。
  await api('provider_save', { id: 'mock', create: true, name: 'Mock', baseUrl: 'http://127.0.0.1:' + mock.port + '/v1', api: 'openai-completions', key: 'test-key', models: [{ id: 'mock-model', input: ['text'] }, { id: 'preset-model', input: ['text'] }] })
  const rolePreset = await api('agent_preset_save', { preset: { name: '模型预设审查员', model: 'mock/preset-model', effort: 'medium', permission: 'read', systemPrompt: 'PRESET_SYSTEM_MARKER：你是只读审查员。', outputFormat: 'PRESET_OUTPUT_MARKER', enabled: true } })
  const modelSession = await api('create_and_prompt', { text: '/scan', cwd: proj, environmentId: 'local', model: 'mock/mock-model', preferences: { permissionMode: 'full' } })
  await new Promise((r) => setTimeout(r, 400))
  await api('start_child', { id: modelSession.id, task: '检查预设执行链', name: '模型预设子代理', permission: 'inherit', presetId: rolePreset.id })
  await new Promise((r) => setTimeout(r, 1800))
  const afterModelPreset = await state()
  const modelSource = afterModelPreset.sessions.find((x) => x.id === modelSession.id)
  const modelChild = modelSource.children.find((c) => c.presetId === rolePreset.id)
  const presetRequest = mock.requests.find((r) => r.model === 'preset-model')
  ok('预设子 Agent 使用指定模型', modelChild?.model === 'mock/preset-model' && !!presetRequest, JSON.stringify({ child: modelChild, requests: mock.requests.map((r) => r.model) }))
  ok('预设角色提示词进入系统消息', JSON.stringify(presetRequest?.messages).includes('PRESET_SYSTEM_MARKER'), JSON.stringify(presetRequest?.messages))
  ok('预设输出格式进入任务', JSON.stringify(presetRequest?.messages).includes('PRESET_OUTPUT_MARKER'))
  ok('预设只读权限不会被父会话 full 放大', modelChild?.permission === 'read')

  await api('start_child', { id: modelSession.id, task: '手动只读检查', name: '手动只读', permission: 'read' })
  await new Promise((r) => setTimeout(r, 1000))
  const afterManualRead = await state()
  const manualSource = afterManualRead.sessions.find((x) => x.id === modelSession.id)
  ok('手动只读子 Agent 保持 read', manualSource.children.find((c) => c.name === '手动只读')?.permission === 'read')

  // 主 Agent 工具链：模拟模型直接调用 review_workspace({ presetId, task })。
  mock.setToolCall('review_workspace', { presetId: 'code-reviewer', task: '检查工作区结构' })
  const toolSession = await api('create_and_prompt', { text: '使用预设审查工作区', cwd: proj, environmentId: 'local', model: 'mock/mock-model', preferences: { permissionMode: 'full' } })
  await new Promise((r) => setTimeout(r, 3000))
  const afterTool = await state()
  const toolSource = afterTool.sessions.find((x) => x.id === toolSession.id)
  const toolChild = toolSource.children.find((c) => c.presetId === 'code-reviewer')
  ok('主 Agent 工具可调用预设 Agent', !!toolChild && toolChild.preset?.name === '代码审查员', JSON.stringify({ children: toolSource.children.map((c) => ({ name: c.name, preset: c.presetId, status: c.status })), messages: toolSource.messages.map((m) => ({ role: m.role, text: m.text?.slice(0, 120) })), requests: mock.requests.length }))
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
}
await mock.close()
fs.rmSync(home, { recursive: true, force: true })
fs.rmSync(proj, { recursive: true, force: true })
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
