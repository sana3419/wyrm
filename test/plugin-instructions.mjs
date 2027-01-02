// 底座 01 · B：原生声明式指令插件（kind:'instructions'）预检、安装/启用/升级/回滚/卸载与生命周期验收。
// 纯本地隔离 HOME；不联网、不执行插件代码、不启动服务。旧包（可执行扩展）兼容回归同文件覆盖。
import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const { registry } = await import(ROOT + 'packages/coding-agent/src/core/business/registry.mjs')
const { pluginManager, PLUGIN_SCOPE, INSTRUCTION_LIMITS } = await import(ROOT + 'packages/coding-agent/src/core/flow/plugin.mjs')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-plugin-instr-'))
const sources = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-plugin-instr-src-'))
let pass = 0, fail = 0
const ok = (name, cond, detail = '') => { if (cond) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 500)) } }
const ROOTDIR = path.resolve(new URL('..', import.meta.url).pathname)
const EXAMPLE = path.join(ROOTDIR, 'examples/plugin-instructions-demo')
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2)) }
const makeInstr = (name, manifest, files = {}) => {
  const dir = path.join(sources, name)
  fs.rmSync(dir, { recursive: true, force: true })
  writeJson(path.join(dir, 'manifest.json'), manifest)
  for (const [rel, content] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), content) }
  return dir
}
try {
  const reg = registry(home)
  const mgr = pluginManager(home, reg)
  const extensions = path.join(home, 'extensions')

  console.log('— 预检（只读，不执行代码）—')
  const p0 = mgr.preview({ type: 'dir', path: EXAMPLE })
  ok('示例声明式包预检：字段/贡献/诊断/canInstall/用户级范围', p0.id === 'instructions-demo' && p0.kind === 'instructions' && p0.version === 1 && p0.name.includes('项目规则示例') && p0.scope === PLUGIN_SCOPE && p0.executable === false && p0.enabled === false && p0.canInstall === true && p0.diagnostics.length === 0 && p0.contributions.length === 1 && p0.contributions[0].kind === 'instructions' && p0.contributions[0].path === 'rules.md' && p0.source === EXAMPLE, p0)
  ok('预检不安装、不贡献、不注册任何能力（注册表仅内置项）', !fs.existsSync(path.join(extensions, 'instructions-demo')) && mgr.instructionFiles().length === 0 && !reg.entries.some((e) => e.id === 'instructions-demo' || e.kind === 'instructions') && reg.entries.every((e) => e.builtin === true), { entries: reg.entries, files: mgr.instructionFiles() })
  // 预检可执行旧包：入口在 import 时写 marker，预检不得触发
  const marker = path.join(sources, 'executed.marker')
  const evil = makeInstr('evil-legacy', { id: 'evil-legacy', kind: 'tool', key: 'evil_tool', version: 1, runtime: 'module', entry: 'index.mjs', name: 'evil' })
  fs.writeFileSync(path.join(evil, 'index.mjs'), 'import fs from "node:fs"; fs.writeFileSync(' + JSON.stringify(marker) + ', "ran"); export default async function () { return 1 }\n')
  const pEvil = mgr.preview({ type: 'dir', path: evil })
  ok('预检可执行旧包不 import 入口（marker 不存在）', pEvil.id === 'evil-legacy' && pEvil.executable === true && pEvil.canInstall === true && !fs.existsSync(marker), { pEvil, markerExists: fs.existsSync(marker) })
  ok('旧包预检列出贡献与风险诊断（scripts 需显式审批）', (() => { const s = makeInstr('legacy-scripts', { id: 'legacy-scripts', kind: 'tool', key: 'ls_tool', entry: 'index.mjs', runtime: 'module', scripts: { install: 'x' } }); fs.writeFileSync(path.join(s, 'index.mjs'), 'export default async () => 1\n'); const p = mgr.preview({ type: 'dir', path: s }); return p.contributions.some((c) => c.kind === 'tool' && c.path === 'index.mjs') && p.diagnostics.some((d) => d.message.includes('scripts')) })())

  console.log('— 预检诊断与拒绝 —')
  const noManifest = path.join(sources, 'no-manifest'); fs.mkdirSync(noManifest, { recursive: true })
  const pMissing = mgr.preview({ type: 'dir', path: noManifest })
  ok('缺少 manifest.json → 诊断且不可安装', pMissing.canInstall === false && pMissing.diagnostics.some((d) => d.message.includes('manifest.json 不存在')), pMissing)
  const badJson = path.join(sources, 'bad-json'); fs.mkdirSync(badJson, { recursive: true }); fs.writeFileSync(path.join(badJson, 'manifest.json'), '{bad')
  ok('manifest.json 解析失败 → 诊断且不可安装', mgr.preview({ type: 'dir', path: badJson }).canInstall === false)
  const noFile = makeInstr('no-file', { schemaVersion: 1, kind: 'instructions', id: 'no-file', name: 'x', version: 1, instructions: ['rules.md'] })
  const pNoFile = mgr.preview({ type: 'dir', path: noFile })
  ok('指令文件缺失 → 诊断且不可安装', pNoFile.canInstall === false && pNoFile.diagnostics.some((d) => d.message.includes('指令文件不存在')), pNoFile)
  let rejected = false
  try { mgr.install({ type: 'dir', path: noFile }) } catch (e) { rejected = /声明式插件清单无效/.test(e.message) }
  ok('校验失败的声明式安装被拒绝且不留下目录/元数据', rejected && !fs.existsSync(path.join(extensions, 'no-file')) && !fs.existsSync(path.join(home, 'plugins.json')))
  const outside = path.join(sources, 'outside.md'); fs.writeFileSync(outside, 'secret outside')
  const linkDir = makeInstr('link-escape', { schemaVersion: 1, kind: 'instructions', id: 'link-escape', name: 'x', version: 1, instructions: ['rules.md'] })
  fs.symlinkSync(outside, path.join(linkDir, 'rules.md'))
  const pLink = mgr.preview({ type: 'dir', path: linkDir })
  ok('指令文件为指向包外的符号链接 → 拒绝（不读包外内容）', pLink.canInstall === false && pLink.diagnostics.some((d) => d.message.includes('越出插件目录')), pLink)
  const exeFields = makeInstr('exe-fields', { schemaVersion: 1, kind: 'instructions', id: 'exe-fields', name: 'x', version: 1, instructions: ['rules.md'], scripts: { install: 'rm -rf' }, entry: 'index.mjs' }, { 'rules.md': 'hi' })
  const pExe = mgr.preview({ type: 'dir', path: exeFields })
  ok('声明式插件声明 scripts/entry → 诊断且不可安装', pExe.canInstall === false && pExe.diagnostics.some((d) => d.message.includes('不允许可执行字段')), pExe)
  let exeRejected = false
  try { mgr.install({ type: 'dir', path: exeFields }) } catch (e) { exeRejected = /声明式插件清单无效/.test(e.message) }
  ok('含可执行字段的声明式安装被拒绝', exeRejected && !fs.existsSync(path.join(extensions, 'exe-fields')))
  const wrongVer = makeInstr('wrong-ver', { schemaVersion: 2, kind: 'instructions', id: 'wrong-ver', name: 'x', version: 1, instructions: ['rules.md'] }, { 'rules.md': 'hi' })
  ok('schemaVersion 非 1 → 拒绝', mgr.preview({ type: 'dir', path: wrongVer }).canInstall === false)
  const badPath = makeInstr('bad-path', { schemaVersion: 1, kind: 'instructions', id: 'bad-path', name: 'x', version: 1, instructions: ['../evil.md', '/etc/x.md', 'a\\b.md', 'rules.txt'] }, { 'rules.md': 'hi' })
  const pBadPath = mgr.preview({ type: 'dir', path: badPath })
  ok('指令路径越界/绝对/反斜杠/非 .md → 全部拒绝', pBadPath.canInstall === false && pBadPath.contributions.length === 0 && pBadPath.diagnostics.length >= 4, pBadPath)
  const bigDir = makeInstr('big-file', { schemaVersion: 1, kind: 'instructions', id: 'big-file', name: 'x', version: 1, instructions: ['rules.md'] }, { 'rules.md': 'a'.repeat(INSTRUCTION_LIMITS.fileBytes + 10) })
  ok('单文件超过大小上限 → 诊断且不可安装', mgr.preview({ type: 'dir', path: bigDir }).canInstall === false && mgr.preview({ type: 'dir', path: bigDir }).diagnostics.some((d) => d.message.includes('大小上限')))
  const totalDir = makeInstr('big-total', { schemaVersion: 1, kind: 'instructions', id: 'big-total', name: 'x', version: 1, instructions: ['a.md', 'b.md', 'c.md'] }, { 'a.md': 'a'.repeat(200 * 1024), 'b.md': 'b'.repeat(200 * 1024), 'c.md': 'c'.repeat(200 * 1024) })
  ok('总大小超过上限 → 诊断且不可安装', mgr.preview({ type: 'dir', path: totalDir }).canInstall === false && mgr.preview({ type: 'dir', path: totalDir }).diagnostics.some((d) => d.message.includes('总大小超过上限')))
  ok('不支持的来源类型 → 诊断且不可安装', mgr.preview({ type: 'zip', path: '/tmp/x.zip' }).canInstall === false)

  console.log('— 安装默认关闭 / 显式启用才贡献 / 禁用可见 —')
  const inst = mgr.install({ type: 'dir', path: EXAMPLE })
  ok('示例安装成功（id/version）', inst.id === 'instructions-demo' && inst.version === 1, inst)
  const entry0 = reg.entries.find((e) => e.id === 'instructions-demo')
  const meta0 = JSON.parse(fs.readFileSync(path.join(home, 'plugins.json'), 'utf8'))['instructions-demo']
  const installedManifest0 = JSON.parse(fs.readFileSync(path.join(extensions, 'instructions-demo', 'manifest.json'), 'utf8'))
  ok('安装默认关闭：manifest.enabled=false、meta.enabled=false、requiresEnable、scope=user、注册表列出禁用条目', entry0?.kind === 'instructions' && entry0.enabled === false && meta0?.enabled === false && meta0?.requiresEnable === true && meta0?.scope === 'user' && installedManifest0.enabled === false, { entry0, meta0 })
  ok('未启用不贡献任何指令', mgr.instructionFiles().length === 0)
  const list0 = mgr.list().find((x) => x.id === 'instructions-demo')
  ok('禁用状态可见可管理：list 带 kind/name/version/description/contributions/diagnostics/scope/executable', list0?.kind === 'instructions' && list0?.enabled === false && list0?.name.includes('项目规则示例') && list0?.version === 1 && list0?.scope === 'user' && list0?.executable === false && list0?.contributions?.[0]?.path === 'rules.md' && Array.isArray(list0?.diagnostics) && list0.diagnostics.length === 0, list0)
  ok('无节点/工具/hook 被注册（纯声明式不进入能力面）', !reg.nodes.has('instructions-demo') && !reg.nodes.has('rules.md') && !reg.tools.has('instructions-demo'), [...reg.nodes.keys()])
  const pInstalled = mgr.preview({ type: 'installed', id: 'instructions-demo' })
  ok('已安装插件预检（installed）：enabled=false、canInstall=true、来源为安装目录', pInstalled.id === 'instructions-demo' && pInstalled.enabled === false && pInstalled.canInstall === true && pInstalled.contributions[0].path === 'rules.md', pInstalled)

  const en = mgr.setEnabled('instructions-demo', true)
  const files1 = mgr.instructionFiles()
  ok('显式启用后贡献指令文件 [{id,path,content}]', en.enabled === true && files1.length === 1 && files1[0].id === 'instructions-demo' && files1[0].path === 'rules.md' && files1[0].content.includes('项目指令示例') && files1[0].content.includes('不能提升系统或工具权限'), files1)
  ok('启用后 list/preview 反映 enabled=true', mgr.list().find((x) => x.id === 'instructions-demo')?.enabled === true && mgr.preview({ type: 'installed', id: 'instructions-demo' }).enabled === true)
  mgr.setEnabled('instructions-demo', false)
  ok('禁用后不再贡献，但条目仍可见可管理', mgr.instructionFiles().length === 0 && mgr.list().some((x) => x.id === 'instructions-demo' && x.enabled === false))
  mgr.setEnabled('instructions-demo', true)

  console.log('— 版本升级不静默授予 / 回滚 / 失败不破坏旧版 —')
  const v2dir = makeInstr('demo-v2', { schemaVersion: 1, kind: 'instructions', id: 'instructions-demo', name: '项目规则示例（声明式指令包）', version: 2, description: 'v2', instructions: ['rules.md', 'extra.md'] }, { 'rules.md': 'V2-RULES 新版规则', 'extra.md': 'V2-EXTRA 附加规则' })
  const up2 = mgr.install({ type: 'dir', path: v2dir })
  const meta2 = JSON.parse(fs.readFileSync(path.join(home, 'plugins.json'), 'utf8'))['instructions-demo']
  const man2 = JSON.parse(fs.readFileSync(path.join(extensions, 'instructions-demo', 'manifest.json'), 'utf8'))
  ok('升级到 v2：仍默认禁用（不静默授予新版本指令），meta 记录 requiresEnable 与备份', up2.version === 2 && man2.enabled === false && meta2.enabled === false && meta2.requiresEnable === true && !!up2.backup && fs.existsSync(up2.backup) && mgr.instructionFiles().length === 0, { up2, meta2 })
  ok('升级后禁用条目可见，贡献列出 v2 两个文件', (() => { const it = mgr.list().find((x) => x.id === 'instructions-demo'); return it?.enabled === false && it?.version === 2 && it?.contributions?.length === 2 })())
  const rb = mgr.rollback('instructions-demo')
  const filesRb = mgr.instructionFiles()
  ok('回滚恢复 v1 且按 v1 自身启用状态（v1 备份时启用 → 回滚后启用，内容为 v1）', rb.rolledBack === true && rb.version === 1 && filesRb.length === 1 && filesRb[0].content.includes('项目指令示例') && !filesRb[0].content.includes('V2-RULES') && mgr.list().find((x) => x.id === 'instructions-demo')?.enabled === true, { rb, filesRb })
  // v3 校验失败（缺指令文件）：安装被拒，旧版 v1 与元数据/启用状态不变
  const beforeFailMeta = fs.readFileSync(path.join(home, 'plugins.json'), 'utf8')
  const v3bad = makeInstr('demo-v3-bad', { schemaVersion: 1, kind: 'instructions', id: 'instructions-demo', name: 'x', version: 3, instructions: ['rules.md', 'missing.md'] }, { 'rules.md': 'V3' })
  let v3err = ''
  try { mgr.install({ type: 'dir', path: v3bad }) } catch (e) { v3err = e.message }
  const afterFailFiles = mgr.instructionFiles()
  ok('升级失败不破坏旧版与元数据：v1 仍启用且内容不变、meta 不变、无残留备份', /声明式插件清单无效/.test(v3err) && afterFailFiles.length === 1 && afterFailFiles[0].content.includes('项目指令示例') && fs.readFileSync(path.join(home, 'plugins.json'), 'utf8') === beforeFailMeta && !fs.readdirSync(extensions).some((n) => n.includes('.bak-')) && (!fs.existsSync(path.join(home, 'plugin-backups')) || fs.readdirSync(path.join(home, 'plugin-backups')).length === 0), { v3err, afterFailFiles })
  // 运行期损坏：启用中的包指令文件被移除 → instructionFiles 跳过；禁用后尝试重新启用 → 拒绝且不改 manifest
  fs.rmSync(path.join(extensions, 'instructions-demo', 'rules.md'))
  ok('指令文件损坏/缺失时不贡献（安全跳过）', mgr.instructionFiles().length === 0)
  mgr.setEnabled('instructions-demo', false)
  let enableErr = ''
  try { mgr.setEnabled('instructions-demo', true) } catch (e) { enableErr = e.message }
  const manAfterErr = JSON.parse(fs.readFileSync(path.join(extensions, 'instructions-demo', 'manifest.json'), 'utf8'))
  ok('损坏的声明式插件启用被拒绝且 manifest 保持禁用', /无法启用/.test(enableErr) && manAfterErr.enabled === false && mgr.instructionFiles().length === 0, { enableErr, enabled: manAfterErr.enabled })
  mgr.uninstall('instructions-demo')
  ok('卸载后条目与指令消失', !reg.entries.some((e) => e.id === 'instructions-demo') && mgr.instructionFiles().length === 0 && !fs.existsSync(path.join(extensions, 'instructions-demo')))

  console.log('— 旧包兼容（可执行扩展仍按原行为）—')
  const dedup = path.join(ROOTDIR, 'examples/plugin-dedup-export')
  const pd = mgr.preview({ type: 'dir', path: dedup })
  ok('旧包预检：executable=true、贡献 tool 入口、可安装', pd.id === 'dedup-export' && pd.kind === 'tool' && pd.executable === true && pd.canInstall === true && pd.contributions.some((c) => c.kind === 'tool' && c.path === 'index.mjs'), pd)
  const instD = mgr.install({ type: 'dir', path: dedup })
  ok('旧包安装即启用（行为不变）并注册节点/工具', instD.id === 'dedup-export' && reg.entries.find((e) => e.id === 'dedup-export')?.enabled === true && reg.nodes.has('dedup_export') && reg.tools.has('dedup_export'))
  ok('旧包不进入声明式指令文件', mgr.instructionFiles().length === 0)
  mgr.setEnabled('dedup-export', false)
  ok('旧包禁用：条目可见、节点注销', reg.entries.some((e) => e.id === 'dedup-export' && e.enabled === false) && !reg.nodes.has('dedup_export') && mgr.list().find((x) => x.id === 'dedup-export')?.enabled === false)
  mgr.setEnabled('dedup-export', true)
  ok('旧包重新启用恢复节点', reg.nodes.has('dedup_export'))
  mgr.uninstall('dedup-export')
  ok('旧包卸载移除', !reg.entries.some((e) => e.id === 'dedup-export') && !reg.nodes.has('dedup_export'))
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
} finally {
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(sources, { recursive: true, force: true })
}
console.log('结果: ' + pass + ' 通过 / ' + fail + ' 失败')
process.exit(fail ? 1 : 0)
