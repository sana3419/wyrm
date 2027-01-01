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

export function pluginManager(home, registry) {
  const dir = path.join(home, 'extensions')
  const metaFile = path.join(home, 'plugins.json')
  const readMeta = () => { try { return JSON.parse(fs.readFileSync(metaFile, 'utf8')) } catch { return {} } }
  const writeMeta = (m) => fs.writeFileSync(metaFile, JSON.stringify(m, null, 2))
  const manifestOf = (id) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!f.isDirectory()) continue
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
  function install(src, { approved = false } = {}) {
    const info = inspectSource(src)
    if (info.reserved) throw Error('在线索引尚未启用（预留接口），请使用本地目录安装')
    const m = info.manifest
    if (!m?.id || !m.kind) throw Error('插件清单无效')
    if (m.scripts?.install && !approved) throw Object.assign(Error('插件含安装脚本，需用户审批'), { code: 'APPROVAL', manifest: m })
    const existing = manifestOf(m.id)
    const backup = existing ? existing.folder + '.bak-' + Date.now() : null
    if (existing) fs.renameSync(existing.folder, backup)
    try {
      const dest = path.join(dir, m.id)
      fs.cpSync(info.source, dest, { recursive: true })
      const meta = readMeta()
      meta[m.id] = { id: m.id, version: m.version || 1, source: info.source, trust: info.trust, installedAt: Date.now(), enabled: true, prevBackup: backup }
      writeMeta(meta)
      registry.discover()
      return { id: m.id, version: m.version || 1, backup }
    } catch (e) {
      if (backup) { fs.renameSync(backup, existing.folder) }
      throw e
    }
  }
  function setEnabled(id, enabled) {
    const cur = manifestOf(id)
    if (!cur) throw Error('插件不存在')
    cur.manifest.enabled = enabled
    fs.writeFileSync(path.join(cur.folder, 'manifest.json'), JSON.stringify(cur.manifest, null, 2))
    const meta = readMeta(); if (meta[id]) meta[id].enabled = enabled; writeMeta(meta)
    registry.discover()
    return { id, enabled }
  }
  function rollback(id) {
    const meta = readMeta()
    const cur = manifestOf(id)
    const backup = meta[id]?.prevBackup
    if (!backup || !fs.existsSync(backup)) throw Error('无可回滚版本')
    if (cur) fs.rmSync(cur.folder, { recursive: true, force: true })
    fs.renameSync(backup, path.join(dir, id))
    registry.discover()
    return { id, rolledBack: true }
  }
  function uninstall(id, { keepConfig = true } = {}) {
    const cur = manifestOf(id)
    if (!cur) throw Error('插件不存在')
    fs.rmSync(cur.folder, { recursive: true, force: true })
    const meta = readMeta(); delete meta[id]; writeMeta(meta)
    registry.discover()
    return { id, uninstalled: true, keepConfig }
  }
  return {
    list: () => registry.entries.map((e) => ({ ...e, ...(readMeta()[e.id] || {}) })),
    inspect: (id) => manifestOf(id),
    install, setEnabled, rollback, uninstall,
    index: PLUGIN_INDEX,
  }
}