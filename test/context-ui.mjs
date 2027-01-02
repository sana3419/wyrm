// Independent D checks for v1 context & project-memory UI component (no backend/network).
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const root = path.resolve(import.meta.dirname, '..')
const code = fs.readFileSync(path.join(root, 'public/context-ui.js'), 'utf8')
const css = fs.readFileSync(path.join(root, 'public/context-ui.css'), 'utf8')
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, detail) }
}
const sandbox = { window: { confirm: () => true }, console }
vm.createContext(sandbox)
vm.runInContext(code, sandbox)
const UI = sandbox.window.ContextUI

console.log('— Context usage details —')
const usage = {
  window: { model: 'mock/m', contextWindow: 128000, thresholdPercent: 80, thresholdTokens: 102400, windowSource: 'model', windowKnown: true },
  tokens: { estimated: 32000, measured: 30000, percent: 25, source: 'provider', parts: [], groups: {} },
  chars: {
    instructions: { enabled: true, root: '/tmp/project-a', supported: true, budget: { used: 120, max: 2048 }, files: [], diagnostics: [], sources: { outputStyle: 'project' } },
    memory: { enabled: true, items: [{ id: 'm1', title: '部署注意事项', chars: 42 }, { id: 'm2', title: '评审清单', chars: 18 }], budget: { used: 60, max: 1928 }, diagnostics: [] },
  },
  pinned: [
    { kind: 'rules', label: '项目规则', source: 'AGENTS.md', chars: 76, presentInTranscript: true, survivesCompaction: true },
    { kind: 'memory', label: '部署注意事项', source: 'memory:m1', chars: 42, pendingNextTurn: true },
  ],
  compaction: { autoThresholdPercent: 80, thresholdTokens: 102400, afterCompaction: false, hasSummary: false, lastMeasured: true, estimated: false },
  unknowns: ['无 provider 上报 usage 的字段按本地估算'],
}
const usageHtml = UI.renderUsageDetails(usage, {})
ok('显示真实模型窗口与实测/估算来源', usageHtml.includes('128K') && usageHtml.includes('模型实测') && usageHtml.includes('25%'), usageHtml.slice(0, 300))
ok('字符预算与规则/记忆来源分开显示且不显示记忆正文', usageHtml.includes('规则预算') && usageHtml.includes('120 字符 / 2048 字符') && usageHtml.includes('记忆预算') && usageHtml.includes('60 字符 / 1928 字符') && usageHtml.includes('部署注意事项') && !usageHtml.includes('memory content marker'), usageHtml.slice(0, 500))
ok('固定项标注本轮/下轮与压缩后保留', usageHtml.includes('本轮已固定') && usageHtml.includes('下轮生效') && usageHtml.includes('压缩后保留'), usageHtml.slice(0, 500))
ok('压缩状态与未知项如实展示', usageHtml.includes('压缩状态') && usageHtml.includes('80%') && usageHtml.includes('未知与未测量'))

const unknownUsage = UI.renderUsageDetails({ window: { windowKnown: false, contextWindow: null }, tokens: { source: 'unknown', percent: null }, unknowns: ['provider usage 未知'] }, {})
ok('未知窗口/用量不伪造 0 或百分比', unknownUsage.includes('未知') && !unknownUsage.includes('0%') && unknownUsage.includes('provider usage 未知'), unknownUsage.slice(0, 300))
const eShapeHtml = UI.renderUsageDetails({
  window: { known: true, contextWindow: 64000 },
  tokenUsage: { estimated: 100, measured: 90, percent: 2, source: 'provider' },
  chars: { instructions: { enabled: true, budget: { used: 39, max: 4096 }, files: [], diagnostics: [] }, memory: { enabled: true, items: [{ id: 'm1', title: 'UI 记忆', chars: 26 }], budget: { used: 26, max: 4057 }, diagnostics: [] } },
  pinned: [{ kind: 'rules', label: '项目规则与插件指令', source: 'project', chars: 39, present: true, survivesCompaction: true }],
  compaction: { autoThresholdPercent: null, thresholdTokens: 47600, afterCompaction: false, hasSummary: false, providerAnchored: true, estimated: false },
}, {})
ok('兼容 E 真实字段（tokenUsage/present/providerAnchored/空阈值）', eShapeHtml.includes('模型实测') && eShapeHtml.includes('本轮已固定') && !eShapeHtml.includes('未进入请求') && eShapeHtml.includes('最近一次实测') && eShapeHtml.includes('未设置'))
const draftUsage = UI.renderUsageDetails({ window: { windowKnown: true, contextWindow: 64000 } }, { draft: true })
ok('草稿不显示伪造用量', draftUsage.includes('草稿尚未发送') && !draftUsage.includes('已用'))

console.log('— Project memory section —')
const disabledState = {
  supported: true, projectEnabled: false, root: '/tmp/project-a', items: [
    { id: 'm1', title: '部署注意事项', content: 'MEMORY_BODY_MARKER', enabled: true, createdAt: 1000, updatedAt: 2000 },
  ], budget: { used: 12, max: 16384 }, diagnostics: [],
}
const disabledHtml = UI.renderMemorySection(disabledState, { projectEnabled: false })
ok('项目未授权时提示记忆不会发送但可管理', disabledHtml.includes('项目规则尚未授权') && disabledHtml.includes('不会读取或发送') && disabledHtml.includes('部署注意事项') && disabledHtml.includes('MEMORY_BODY_MARKER') === false, disabledHtml.slice(0, 500))
ok('记忆列表显示启停/字符/预览编辑删除入口', disabledHtml.includes('已启用') && disabledHtml.includes('预览') && disabledHtml.includes('编辑') && disabledHtml.includes('停用') && disabledHtml.includes('删除') && disabledHtml.includes('12 字符'), disabledHtml.slice(0, 500))
const previewHtml = UI.renderMemorySection({ ...disabledState, projectEnabled: true, preview: { id: 'm1', title: '部署注意事项', content: 'MEMORY_BODY_MARKER' } }, { projectEnabled: true })
ok('预览显示记忆正文且明确下轮发送范围', previewHtml.includes('MEMORY_BODY_MARKER') && previewHtml.includes('下一轮模型请求') && previewHtml.includes('不提升系统或工具权限'))
const editorHtml = UI.renderMemorySection({ ...disabledState, projectEnabled: true, editing: { id: 'm1', title: '部署注意事项', content: 'MEMORY_BODY_MARKER', enabled: true } }, { projectEnabled: true })
ok('编辑态含标题/内容/默认停用提示/保存取消', editorHtml.includes('data-ctx-memory-form') && editorHtml.includes('maxlength="120"') && editorHtml.includes('maxlength="65536"') && editorHtml.includes('启用此记忆') && editorHtml.includes('保存记忆') && editorHtml.includes('取消'))
const unsupportedHtml = UI.renderMemorySection({ supported: false, reason: '项目规则仅支持本机环境；远端运行环境暂不可用' })
ok('不支持环境明确原因且无新建按钮可用态', unsupportedHtml.includes('远端运行环境暂不可用') && unsupportedHtml.includes('data-ctx-memory-action="new" disabled'), unsupportedHtml.slice(0, 400))
ok('样式使用 F token 且无 zoom/全局 soft 覆盖', css.includes('--ui-selected-bg') && css.includes('--ui-tag-bg') && css.includes('--ui-mark') && !/zoom\s*:/.test(css) && !/--soft\s*:/.test(css))

console.log('— Mount controller (injected actions, no hidden state) —')
const listeners = new Map()
const rootEl = {
  innerHTML: '',
  addEventListener(type, fn) { listeners.set(type, fn) },
  removeEventListener(type) { listeners.delete(type) },
  querySelector() { return null },
}
const calls = []
let items = [{ id: 'm1', title: '部署注意事项', content: 'MEMORY_BODY_MARKER', enabled: false, createdAt: 1000, updatedAt: 2000 }]
const actions = {
  list: async () => { calls.push(['list']); return { supported: true, enabled: true, root: '/tmp/project-a', items: items.map((x) => ({ ...x })), budget: { used: 12, max: 16384 }, diagnostics: [] } },
  save: async (payload) => {
    calls.push(['save', payload])
    if (payload.memoryId) items = items.map((x) => x.id === payload.memoryId ? { ...x, title: payload.title, content: payload.content, enabled: payload.enabled, updatedAt: 3000 } : x)
    else items.push({ id: 'm2', title: payload.title, content: payload.content, enabled: payload.enabled, createdAt: 3000, updatedAt: 3000 })
    return { ok: true }
  },
  setEnabled: async (payload) => { calls.push(['setEnabled', payload]); items = items.map((x) => x.id === payload.memoryId ? { ...x, enabled: payload.enabled } : x); return { ok: true } },
  remove: async (payload) => { calls.push(['remove', payload]); items = items.filter((x) => x.id !== payload.memoryId); return { ok: true } },
}
const controller = UI.mountMemory(rootEl, { actions, owner: { sessionId: 's1' }, projectEnabled: true, root: '/tmp/project-a' })
await controller.refresh()
ok('控制器通过注入 actions 加载列表并渲染', calls[0]?.[0] === 'list' && rootEl.innerHTML.includes('部署注意事项') && rootEl.innerHTML.includes('停用') && controller.state().items.length === 1)
await controller.refresh()
// Preview + edit/toggle/delete via DOM action dispatch.
const dispatch = async (type, event) => { const fn = listeners.get(type); if (fn) await fn(event) }
await dispatch('click', { target: { closest: (sel) => sel === '[data-ctx-memory-action]' ? { dataset: { ctxMemoryAction: 'toggle', ctxMemoryId: 'm1' } } : null } })
ok('启用操作调用注入动作并刷新列表', calls.some(([name, p]) => name === 'setEnabled' && p.memoryId === 'm1' && p.enabled === true) && controller.state().items[0].enabled === true)
controller.openEditor(controller.state().items[0])
ok('编辑态打开并保留字段', rootEl.innerHTML.includes('data-ctx-memory-form') && controller.state().editing.title === '部署注意事项')
await dispatch('input', { target: { name: 'title', value: '部署注意事项（改）', closest: () => true } })
sandbox.window.confirm = () => false
controller.closeEditor(false)
ok('未保存编辑取消时受保护（confirm 拒绝不丢编辑）', controller.state().editing?.title === '部署注意事项（改）' && rootEl.innerHTML.includes('data-ctx-memory-form'))
sandbox.window.confirm = () => true
await dispatch('input', { target: { name: 'content', value: 'UPDATED_MEMORY_MARKER', closest: () => true } })
await dispatch('submit', { target: { matches: () => true }, preventDefault() {} })
ok('保存编辑调用注入动作并更新列表', calls.some(([name, p]) => name === 'save' && p.memoryId === 'm1' && p.title === '部署注意事项（改）' && p.content === 'UPDATED_MEMORY_MARKER') && rootEl.innerHTML.includes('部署注意事项（改）') && controller.state().editing === null)
await dispatch('click', { target: { closest: (sel) => sel === '[data-ctx-memory-action]' ? { dataset: { ctxMemoryAction: 'delete', ctxMemoryId: 'm1' } } : null } })
ok('删除经确认后调用注入动作并移除条目', calls.some(([name, p]) => name === 'remove' && p.memoryId === 'm1') && controller.state().items.length === 0 && rootEl.innerHTML.includes('还没有项目记忆'))
controller.destroy()
ok('destroy 移除事件监听', listeners.size === 0)

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
