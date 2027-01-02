import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { registry, flowToolKey } = await import(ROOT + 'packages/coding-agent/src/core/business/registry.mjs')
const { pluginManager } = await import(ROOT + 'packages/coding-agent/src/core/flow/plugin.mjs')
const { createCapabilityRegistry } = await import(ROOT + 'packages/coding-agent/src/core/flow/capability.mjs')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-flow-specialty-3-'))
const extensions = path.join(home, 'extensions')
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => { if (condition) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) } }
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2)) }
const signal = new AbortController().signal

try {
  console.log('— Flow manifest 注册与连字符 ID —')
  const workflowId = 'demo-flow'
  const key = flowToolKey(workflowId)
  ok('连字符 ID 编码为合法工具 key', /^[A-Za-z_][A-Za-z0-9_]{0,54}$/.test(key), key)
  ok('不同 workflow ID 不折叠到同一 key', new Set([flowToolKey('demo-flow'), flowToolKey('demo_flow'), flowToolKey('demo.hflow'), flowToolKey('demo_hflow')]).size === 4)
  writeJson(path.join(extensions, 'published-flow', 'manifest.json'), {
    id: 'wf-demo-flow', kind: 'tool', key, name: '连字符流程', description: 'demo-flow published capability',
    runtime: 'flow', workflow: workflowId, version: 1,
  })
  const reg = registry(home)
  const flowCalls = []
  reg.setFlowRunner(async (workflow, params, context) => { flowCalls.push({ workflow, params, context }); return { workflow, params, context } })
  reg.discover()
  ok('无 entry 的 Flow manifest 注册成功', reg.nodes.has(key) && !reg.entries.some((entry) => entry.id === 'wf-demo-flow' && entry.error))
  const capability = createCapabilityRegistry({ home, registry: reg, environments: { local: {} } })
  const found = capability.search('demo-flow')
  ok('capability_search 可发现 published flow', found.filter((item) => item.id === key).length === 1, JSON.stringify(found))
  const described = capability.describe(key)
  ok('capability_describe 返回契约', described?.id === key && described?.kind === 'node', JSON.stringify(described))
  const invoked = await capability.invoke(key, { value: 7 }, { cwd: '/tmp/flow-cwd', runId: 'run-flow-1', signal })
  ok('capability_invoke 调用 Flow 运行器', invoked.workflow === workflowId && invoked.params.value === 7 && invoked.context.cwd === '/tmp/flow-cwd' && invoked.context.runId === 'run-flow-1', JSON.stringify(invoked))
  const direct = await reg.nodes.get(key)([], { params: { value: 8 } }, signal, {
    cwd: '/tmp/flow-cwd', runId: 'run-flow-2', owner: 'session-1', environmentId: 'env-1', model: 'model-1',
  })
  ok('Flow handler 保留 owner/environment/model/cwd', direct.context.owner === 'session-1' && direct.context.environmentId === 'env-1' && direct.context.model === 'model-1' && direct.context.cwd === '/tmp/flow-cwd', JSON.stringify(direct.context))
  const toolDefs = new Map()
  reg.businessTools({ registerTool: (definition) => toolDefs.set(definition.name, definition) })
  const agentTool = toolDefs.get('ext_' + key)
  const agentResult = await agentTool.execute({}, { params: { value: 9 } }, signal, null, {
    cwd: '/tmp/agent-cwd', sessionId: 'session-agent', environmentId: 'env-agent', model: { provider: 'provider-agent', id: 'model-agent' },
  })
  const agentCall = flowCalls.at(-1)
  ok('Agent ext_* 调用保留工作台上下文', agentResult.details.result.params.value === 9 && agentCall.context.owner === 'session-agent' && agentCall.context.environmentId === 'env-agent' && agentCall.context.model === 'provider-agent/model-agent' && agentCall.context.cwd === '/tmp/agent-cwd', JSON.stringify(agentCall.context))

  writeJson(path.join(extensions, 'bad-workflow', 'manifest.json'), { id: 'wf-bad-workflow', kind: 'tool', key: 'wf_bad_workflow', runtime: 'flow', workflow: '../bad' })
  writeJson(path.join(extensions, 'bad-key', 'manifest.json'), { id: 'wf-bad-key', kind: 'tool', key: 'wf_bad-key', runtime: 'flow', workflow: 'good-flow' })
  const errors = reg.discover()
  ok('非法 workflow 注册失败且可见', errors.some((entry) => entry.id === 'wf-bad-workflow') && !reg.nodes.has('wf_bad_workflow'), JSON.stringify(errors))
  ok('非法/不匹配 key 注册失败且可见', errors.some((entry) => entry.id === 'wf-bad-key') && !reg.nodes.has('wf_bad-key'), JSON.stringify(errors))
  fs.rmSync(path.join(extensions, 'bad-workflow'), { recursive: true, force: true })
  fs.rmSync(path.join(extensions, 'bad-key'), { recursive: true, force: true })
  reg.discover()

  console.log('— 插件 v1→v2→rollback 与失败清理 —')
  const sources = path.join(home, 'sources')
  const pluginId = 'versioned-plugin'
  const pluginKey = 'versioned_plugin'
  const writePlugin = (version, badKey = false) => {
    const source = path.join(sources, 'v' + version)
    writeJson(path.join(source, 'manifest.json'), {
      id: pluginId, kind: 'tool', key: badKey ? 'bad-key' : pluginKey, entry: 'index.mjs', runtime: 'module',
      name: 'Versioned plugin', description: 'versioned plugin v' + version, version,
    })
    fs.writeFileSync(path.join(source, 'index.mjs'), `export default async function () { return { version: ${version} } }\n`)
    return source
  }
  const manager = pluginManager(home, reg)
  const installVersion = (version, badKey = false) => manager.install({ type: 'dir', path: writePlugin(version, badKey) })
  installVersion(1)
  ok('v1 安装后恰好一个能力', capability.search('versioned plugin').filter((item) => item.id === pluginKey).length === 1)
  ok('v1 可调用', (await capability.invoke(pluginKey, {}, { signal })).version === 1)
  const upgraded = installVersion(2)
  ok('v2 安装后恰好一个能力', capability.search('versioned plugin').filter((item) => item.id === pluginKey).length === 1)
  const v2Result = await capability.invoke(pluginKey, {}, { signal })
  ok('v2 可调用', v2Result.version === 2, JSON.stringify(v2Result))
  ok('备份位于 live extensions 之外', upgraded.backup && !upgraded.backup.startsWith(extensions + path.sep) && fs.existsSync(upgraded.backup), upgraded.backup)
  ok('live extensions 不含备份目录', !fs.readdirSync(extensions).some((name) => name.includes('.bak-')))
  const legacyBackup = path.join(extensions, pluginId + '.bak-123')
  fs.cpSync(path.join(extensions, pluginId), legacyBackup, { recursive: true })
  reg.discover()
  ok('旧版 live 备份不可见', capability.search('versioned plugin').filter((item) => item.id === pluginKey).length === 1 && manager.inspect(pluginId).folder === path.join(extensions, pluginId))
  fs.rmSync(legacyBackup, { recursive: true, force: true })
  manager.rollback(pluginId)
  ok('rollback 后恰好一个能力', capability.search('versioned plugin').filter((item) => item.id === pluginKey).length === 1)
  ok('rollback 恢复 v1', (await capability.invoke(pluginKey, {}, { signal })).version === 1)
  ok('rollback 消费备份', !fs.existsSync(upgraded.backup))
  let upgradeFailed = false
  try { installVersion(3, true) } catch (error) { upgradeFailed = /插件注册失败/.test(error.message) }
  ok('失败安装返回注册错误', upgradeFailed)
  ok('失败升级保持 v1 且恰好一个能力', (await capability.invoke(pluginKey, {}, { signal })).version === 1 && capability.search('versioned plugin').filter((item) => item.id === pluginKey).length === 1)
  ok('失败升级清理新目录与备份', !fs.readdirSync(extensions).some((name) => name.includes('.bak-')) && (!fs.existsSync(path.join(home, 'plugin-backups')) || fs.readdirSync(path.join(home, 'plugin-backups')).length === 0))
  manager.uninstall(pluginId)
  ok('卸载后能力消失', !capability.search('versioned plugin').some((item) => item.id === pluginKey) && !reg.entries.some((entry) => entry.id === pluginId))
  let firstInstallFailed = false
  try { installVersion(4, true) } catch (error) { firstInstallFailed = /插件注册失败/.test(error.message) }
  ok('首次失败安装不留下半装目录', firstInstallFailed && !fs.existsSync(path.join(extensions, pluginId)) && !reg.nodes.has(pluginKey))
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
} finally {
  fs.rmSync(home, { recursive: true, force: true })
}
console.log(`结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
