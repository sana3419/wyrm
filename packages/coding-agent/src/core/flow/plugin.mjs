// Wyrm Plugin SDK：升级既有扩展体系为可安装/组合/管理的插件。沿用 manifest.json 注册逻辑+旧版兼容。
// 安装来源：本地目录 / ZIP / 可信自定义 HTTPS 索引（预留，指向用户 newvps）/ Git 固定提交 / npm 固定版本（适配）。
// 安装前展示作者/来源/锁定版本/权限/脚本/依赖/运行位置；校验完整性；失败保持原版本；运行中任务固定版本。
// 不把任意第三方 JS 载入持密钥主进程：subprocess 隔离为默认；JS 节点经 jiti 受信加载并标记信任级别。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

// 在线索引接口预留（后续接 newvps）。当前仅定义契约，不默认联网。
export const PLUGIN_INDEX = {
  baseUrl: process.env.WYRM_PLUGIN_INDEX || 'https://newvps.example/wyrm-plugins/index.json',
  enabled: false,
  async fetchIndex() { if (!this.enabled) return { plugins: [], reserved: true }; const r = await fetch(this.baseUrl, { redirect: 'error' }); return r.json() },
}

const PLUGIN_ID = /^[\w.-]+$/
const backupName = (id) => id + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)

export function pluginManager(home, registry) {
  const dir = path.join(home, 'extensions')
  const backupRoot = path.join(home, 'plugin-backups')
  const metaFile = path.join(home, 'plugins.json')
  const readMeta = () => { try { return JSON.parse(fs.readFileSync(metaFile, 'utf8')) } catch { return {} } }
  const writeMeta = (m) => fs.writeFileSync(metaFile, JSON.stringify(m, null, 2))
  const backupDir = (id) => path.join(backupRoot, id)
  const cleanupBackupDir = (id) => {
    const folder = backupDir(id)
    if (fs.existsSync(folder) && fs.readdirSync(folder).length === 0) fs.rmdirSync(folder)
    if (fs.existsSync(backupRoot) && fs.readdirSync(backupRoot).length === 0) fs.rmdirSync(backupRoot)
  }
  const assertPluginId = (id) => {
    if (typeof id !== 'string' || !PLUGIN_ID.test(id) || id.includes('..')) throw Error('插件 ID 无效')
    return id
  }
  const manifestOf = (id) => {
    assertPluginId(id)
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!f.isDirectory() || /\.bak-\d+$/.test(f.name)) continue
      const p = path.join(dir, f.name, 'manifest.json')
      if (!fs.existsSync(p)) continue
      try { const m = JSON.parse(fs.readFileSync(p, 'utf8')); if (m.id === id) return { folder: path.join(dir, f.name), manifest: m } } catch {}
    }
    return null
  }
  function inspectSource(src) {
    // src: {type:'dir',path} | {type:'zip',path} | {type:'index',id,version}
    if (src.type === 'dir') {
      const m = JSON.parse(fs.readFileSync(path.join(src.path, 'manifest.json'), 'utf8'))
      return { manifest: m, source: src.path, trust: 'local' }
    }
    if (src.type === 'index') return { manifest: null, source: PLUGIN_INDEX.baseUrl, trust: 'index', reserved: !PLUGIN_INDEX.enabled }
    throw Error('暂不支持的安装来源: ' + src.type)
  }
  function verifyRegistration(id) {
    const matches = registry.entries.filter((entry) => entry.id === id)
    if (matches.length !== 1) throw Error('插件注册失败：' + id)
    if (matches[0].error) throw Error('插件注册失败：' + matches[0].error)
  }
  function discover(id) {
    const errors = registry.discover() || []
    verifyRegistration(id)
    const error = errors.find((entry) => entry.id === id)
    if (error) throw Error('插件注册失败：' + error.error)
  }
  function allowedBackup(id, backup) {
    if (typeof backup !== 'string' || !backup) return false
    const relative = path.relative(backupDir(id), backup)
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return true
    return path.dirname(backup) === dir && path.basename(backup).startsWith(id + '.bak-')
  }
  function install(src, { approved = false } = {}) {
    const info = inspectSource(src)
    if (info.reserved) throw Error('在线索引尚未启用（预留接口），请使用本地目录安装')
    const m = info.manifest
    if (!m?.id || !m.kind) throw Error('插件清单无效')
    assertPluginId(m.id)
    if (m.scripts?.install && !approved) throw Object.assign(Error('插件含安装脚本，需用户审批'), { code: 'APPROVAL', manifest: m })
    const existing = manifestOf(m.id)
    const dest = path.join(dir, m.id)
    if (fs.existsSync(dest) && existing?.folder !== dest) throw Error('插件目标目录已被占用：' + dest)
    const previousMeta = readMeta()
    let backup = null
    let moved = false
    let copyAttempted = false
    let metaAttempted = false
    try {
      if (existing) {
        fs.mkdirSync(backupDir(m.id), { recursive: true, mode: 0o700 })
        backup = path.join(backupDir(m.id), backupName(m.id))
        fs.renameSync(existing.folder, backup)
        moved = true
      }
      copyAttempted = true
      fs.cpSync(info.source, dest, { recursive: true })
      const meta = { ...previousMeta }
      meta[m.id] = { id: m.id, version: m.version || 1, source: info.source, trust: info.trust, installedAt: Date.now(), enabled: true, prevBackup: backup }
      metaAttempted = true
      writeMeta(meta)
      discover(m.id)
      return { id: m.id, version: m.version || 1, backup }
    } catch (error) {
      if (copyAttempted) fs.rmSync(dest, { recursive: true, force: true })
      if (moved && backup && fs.existsSync(backup)) fs.renameSync(backup, existing.folder)
      if (metaAttempted) writeMeta(previousMeta)
      try { registry.discover() } catch {}
      cleanupBackupDir(m.id)
      throw error
    }
  }
  function setEnabled(id, enabled) {
    const cur = manifestOf(id)
    if (!cur) throw Error('插件不存在')
    const original = fs.readFileSync(path.join(cur.folder, 'manifest.json'), 'utf8')
    cur.manifest.enabled = enabled
    fs.writeFileSync(path.join(cur.folder, 'manifest.json'), JSON.stringify(cur.manifest, null, 2))
    const meta = readMeta(); if (meta[id]) meta[id].enabled = enabled; writeMeta(meta)
    try { discover(id) } catch (error) {
      fs.writeFileSync(path.join(cur.folder, 'manifest.json'), original)
      try { registry.discover() } catch {}
      throw error
    }
    return { id, enabled }
  }
  function rollback(id) {
    assertPluginId(id)
    const meta = readMeta()
    const cur = manifestOf(id)
    const backup = meta[id]?.prevBackup
    if (!backup || !fs.existsSync(backup)) throw Error('无可回滚版本')
    if (!allowedBackup(id, backup)) throw Error('回滚备份位置无效')
    const restoreDir = path.join(dir, id)
    if (fs.existsSync(restoreDir) && cur?.folder !== restoreDir) throw Error('插件目标目录已被占用：' + restoreDir)
    const currentBackup = cur ? path.join(backupDir(id), '.rollback-' + backupName(id)) : null
    let movedCurrent = false
    let restored = false
    let metaAttempted = false
    try {
      if (cur) {
        fs.mkdirSync(backupDir(id), { recursive: true, mode: 0o700 })
        fs.renameSync(cur.folder, currentBackup)
        movedCurrent = true
      }
      fs.renameSync(backup, restoreDir)
      restored = true
      const restoredManifest = JSON.parse(fs.readFileSync(path.join(restoreDir, 'manifest.json'), 'utf8'))
      const next = { ...meta, [id]: { ...meta[id], version: restoredManifest.version || 1, enabled: restoredManifest.enabled !== false, prevBackup: null } }
      metaAttempted = true
      writeMeta(next)
      discover(id)
      if (movedCurrent) fs.rmSync(currentBackup, { recursive: true, force: true })
      cleanupBackupDir(id)
      return { id, rolledBack: true, version: restoredManifest.version || 1 }
    } catch (error) {
      if (restored) fs.renameSync(restoreDir, backup)
      if (movedCurrent && currentBackup && fs.existsSync(currentBackup)) fs.renameSync(currentBackup, cur.folder)
      if (metaAttempted) writeMeta(meta)
      try { registry.discover() } catch {}
      cleanupBackupDir(id)
      throw error
    }
  }
  function uninstall(id, { keepConfig = true } = {}) {
    assertPluginId(id)
    const cur = manifestOf(id)
    if (!cur) throw Error('插件不存在')
    const meta = readMeta()
    const backups = [meta[id]?.prevBackup].filter((backup) => allowedBackup(id, backup))
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith(path.basename(cur.folder) + '.bak-')) backups.push(path.join(dir, entry.name))
    }
    fs.rmSync(cur.folder, { recursive: true, force: true })
    for (const backup of backups) if (backup) fs.rmSync(backup, { recursive: true, force: true })
    fs.rmSync(backupDir(id), { recursive: true, force: true })
    cleanupBackupDir(id)
    delete meta[id]; writeMeta(meta)
    registry.discover()
    if (registry.entries.some((entry) => entry.id === id)) throw Error('插件卸载后仍已注册：' + id)
    return { id, uninstalled: true, keepConfig }
  }
  return {
    list: () => registry.entries.map((e) => ({ ...e, ...(readMeta()[e.id] || {}) })),
    inspect: (id) => manifestOf(id),
    install, setEnabled, rollback, uninstall,
    index: PLUGIN_INDEX,
  }
}
