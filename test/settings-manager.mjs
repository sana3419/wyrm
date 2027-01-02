import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const { SettingsManager, FileSettingsStorage } = await import('../packages/coding-agent/src/core/settings-manager.ts')

let pass = 0, fail = 0
const ok = (name, condition, detail = '') => {
  if (condition) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, detail) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-settings-manager-'))
try {
  console.log('— 内存覆盖层持久性 —')
  const manager = SettingsManager.inMemory({ theme: 'light', defaultModel: 'provider/a' })
  manager.applyOverrides({ theme: 'dark', compaction: { enabled: false } })
  manager.setDefaultModel('provider/b')
  let effective = manager.getSettings()
  ok('保存字段后覆盖层仍生效', effective.theme === 'dark' && effective.compaction?.enabled === false && effective.defaultModel === 'provider/b', JSON.stringify(effective))
  await manager.flush()
  await manager.reload()
  effective = manager.getSettings()
  ok('重载后覆盖层仍生效', effective.theme === 'dark' && effective.compaction?.enabled === false && effective.defaultModel === 'provider/b', JSON.stringify(effective))
  manager.applyOverrides({ compaction: { reserveTokens: 1234 } })
  effective = manager.getSettings()
  ok('覆盖层递归合并而非覆盖旧键', effective.compaction?.enabled === false && effective.compaction?.reserveTokens === 1234, JSON.stringify(effective))

  console.log('— 文件存储在并发创建时合并最新内容 —')
  const cwd = path.join(dir, 'project')
  const agentDir = path.join(dir, 'agent')
  fs.mkdirSync(cwd, { recursive: true })
  const storage = new FileSettingsStorage(cwd, agentDir)
  const file = path.join(agentDir, 'settings.json')
  let calls = 0
  storage.withLock('global', (current) => {
    calls++
    if (calls === 1) {
      // Simulate another process creating the file after our initial existence check.
      fs.mkdirSync(agentDir, { recursive: true })
      fs.writeFileSync(file, JSON.stringify({ theme: 'light' }), 'utf-8')
      return JSON.stringify({ theme: 'dark' })
    }
    return JSON.stringify({ ...JSON.parse(current), theme: 'dark' })
  })
  const merged = JSON.parse(fs.readFileSync(file, 'utf-8'))
  ok('缺失文件被并发创建时不会覆盖新字段', merged.theme === 'dark' && calls === 2, JSON.stringify({ merged, calls }))

  console.log('— SettingsManager 文件往返 —')
  const fileManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true })
  fileManager.setDefaultModel('provider/file')
  fileManager.applyOverrides({ hideThinkingBlock: true })
  await fileManager.flush()
  const saved = JSON.parse(fs.readFileSync(file, 'utf-8'))
  ok('全局设置写入磁盘且不写覆盖层', saved.defaultModel === 'provider/file' && saved.hideThinkingBlock === undefined, JSON.stringify(saved))
  const reopened = SettingsManager.create(cwd, agentDir, { projectTrusted: true })
  ok('重新打开后读取设置且不写入覆盖层', reopened.getDefaultModel() === 'provider/file' && reopened.getHideThinkingBlock() === false && fileManager.getHideThinkingBlock() === true, JSON.stringify({ reopened: reopened.getSettings(), fileManager: fileManager.getSettings() }))
} catch (error) {
  fail++
  console.log('  ✗ 异常:', error.stack || error.message)
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
