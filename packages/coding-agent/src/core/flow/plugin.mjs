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

// ── 声明式指令插件（kind:'instructions'，schemaVersion:1）────────────────────
// 纯数据包：只声明 instructions:['rules.md']，不含入口/脚本/运行时；预检与安装只读解析，不执行任何代码。
// 启用范围为用户级（scope:'user'），安装默认关闭，升级后也需显式重新启用（不静默授予）。
export const PLUGIN_SCOPE = 'user'
export const INSTRUCTION_LIMITS = { files: 16, fileBytes: 256 * 1024, totalBytes: 512 * 1024, pathLength: 200 }
const DECLARATIVE_FORBIDDEN = ['scripts', 'entry', 'runtime', 'nodes', 'hooks', 'events', 'main', 'bin', 'install']
export function isPlainInstructionPath(p) {
  if (typeof p !== 'string' || !p || p.length > INSTRUCTION_LIMITS.pathLength) return false
  if (p.startsWith('/') || p.includes('\\') || p.includes('\0')) return false
  if (!/^[A-Za-z0-9._/-]+$/.test(p)) return false
  if (p.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return false
  return /\.md$/i.test(p)
}
export function validateDeclarativeManifest(m) {
  const diagnostics = []
  const add = (message) => diagnostics.push({ message })
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { ok: false, diagnostics: [{ message: 'manifest 必须是 JSON 对象' }], instructions: [] }
  if (m.schemaVersion !== 1) add('声明式插件需要 schemaVersion: 1')
  if (m.kind !== 'instructions') add('声明式插件 kind 必须为 instructions')
  if (typeof m.id !== 'string' || !PLUGIN_ID.test(m.id) || m.id.includes('..')) add('插件 ID 无效')
  for (const key of DECLARATIVE_FORBIDDEN) if (Object.hasOwn(m, key)) add('纯声明式插件不允许可执行字段：' + key)
  if (m.name != null && typeof m.name !== 'string') add('name 必须为字符串')
  if (m.version != null && !(Number.isSafeInteger(m.version) && m.version > 0)) add('version 必须为正整数')
  if (!Array.isArray(m.instructions) || !m.instructions.length) add('声明式插件缺少 instructions 指令文件列表')
  const instructions = []
  const seen = new Set()
  if (Array.isArray(m.instructions)) {
    if (m.instructions.length > INSTRUCTION_LIMITS.files) add('指令文件数量超过上限（' + INSTRUCTION_LIMITS.files + '）')
    for (const p of m.instructions) {
      if (!isPlainInstructionPath(p)) { add('指令文件路径无效（仅允许包内相对 .md 路径）：' + String(p).slice(0, 80)); continue }
      if (seen.has(p)) { add('指令文件重复：' + p); continue }
      seen.add(p)
      instructions.push(p)
    }
  }
  return { ok: diagnostics.length === 0, diagnostics, instructions }
}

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
    const declarative = m.kind === 'instructions'
    if (declarative) {
      // 纯声明式插件：安装前完整校验（清单 + 指令文件），失败不触碰旧版与元数据；安装默认关闭（不静默授予）。
      const v = validateInstructionFolder(info.source, m)
      if (!v.ok) throw Error('声明式插件清单无效：' + (v.diagnostics[0]?.message || '校验失败'))
    }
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
      if (declarative) {
        // 安装（含升级）一律先禁用：只有用户显式启用后才贡献指令；版本升级不静默授予新内容。
        const installedPath = path.join(dest, 'manifest.json')
        const installed = JSON.parse(fs.readFileSync(installedPath, 'utf8'))
        installed.enabled = false
        fs.writeFileSync(installedPath, JSON.stringify(installed, null, 2))
      }
      const meta = { ...previousMeta }
      meta[m.id] = { id: m.id, version: m.version || 1, source: info.source, trust: info.trust, installedAt: Date.now(), enabled: !declarative, ...(declarative ? { scope: PLUGIN_SCOPE, requiresEnable: true } : {}), prevBackup: backup }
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
    if (enabled && cur.manifest.kind === 'instructions') {
      // 启用前校验清单与指令文件；不可用则拒绝且不改动 manifest/meta（旧状态保持）。
      const v = validateInstructionFolder(cur.folder, cur.manifest)
      if (!v.ok) throw Error('无法启用：' + (v.diagnostics[0]?.message || '声明式插件校验失败'))
    }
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
  // 读取包内指令文件：安全相对 .md、真实路径必须仍在包目录内（禁符号链接越界）、普通文件、大小受限。
  function readInstructionFile(folder, rel) {
    if (!isPlainInstructionPath(rel)) return { ok: false, message: '指令文件路径无效：' + String(rel).slice(0, 80) }
    let rootReal, real
    try { rootReal = fs.realpathSync(folder) } catch { return { ok: false, message: '插件目录不存在' } }
    try { real = fs.realpathSync(path.join(folder, rel)) } catch { return { ok: false, message: '指令文件不存在：' + rel } }
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) return { ok: false, message: '指令文件越出插件目录：' + rel }
    let st
    try { st = fs.statSync(real) } catch { return { ok: false, message: '指令文件不可读：' + rel } }
    if (!st.isFile()) return { ok: false, message: '指令文件不是普通文件：' + rel }
    if (st.size > INSTRUCTION_LIMITS.fileBytes) return { ok: false, message: '指令文件超过大小上限（' + Math.round(INSTRUCTION_LIMITS.fileBytes / 1024) + 'KB）：' + rel }
    try { return { ok: true, content: fs.readFileSync(real, 'utf8'), size: st.size } } catch (e) { return { ok: false, message: '读取指令文件失败：' + rel + '（' + e.message + '）' } }
  }
  function validateInstructionFolder(folder, manifest) {
    const v = validateDeclarativeManifest(manifest)
    const diagnostics = v.diagnostics.slice()
    let total = 0
    for (const rel of v.instructions) {
      const r = readInstructionFile(folder, rel)
      if (!r.ok) { diagnostics.push({ message: r.message }); continue }
      total += r.size
      if (total > INSTRUCTION_LIMITS.totalBytes) { diagnostics.push({ message: '指令文件总大小超过上限（' + Math.round(INSTRUCTION_LIMITS.totalBytes / 1024) + 'KB）' }); break }
    }
    return { ok: diagnostics.length === 0, diagnostics, instructions: v.instructions }
  }
  function resolvePreviewSource(source) {
    if (typeof source === 'string' && source) return { type: 'dir', path: source }
    if (source && typeof source === 'object') {
      if (source.type === 'dir' && typeof source.path === 'string' && source.path) return { type: 'dir', path: source.path }
      if ((source.type === 'installed' || source.type === undefined) && typeof source.id === 'string' && source.id) return { type: 'installed', id: source.id }
      return { type: String(source.type || 'unknown') }
    }
    return { type: 'unknown' }
  }
  // 只读预检：解析 manifest 与声明文件；绝不 import 入口、不执行 scripts、不改动任何文件。
  function preview(source) {
    const src = resolvePreviewSource(source)
    const out = { id: '', name: '', version: null, kind: '', description: '', source: '', enabled: false, contributions: [], diagnostics: [], canInstall: false, scope: PLUGIN_SCOPE, executable: false }
    const diag = (message) => out.diagnostics.push({ message })
    let folder = ''
    let manifest = null
    if (src.type === 'dir') {
      folder = path.resolve(src.path)
      out.source = src.path
      const mf = path.join(folder, 'manifest.json')
      let st = null
      try { st = fs.lstatSync(mf) } catch {}
      if (!st) { diag('manifest.json 不存在'); return out }
      if (!st.isFile() && !st.isSymbolicLink()) { diag('manifest.json 不是文件'); return out }
      try { manifest = JSON.parse(fs.readFileSync(mf, 'utf8')) } catch (e) { diag('manifest.json 解析失败：' + e.message); return out }
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) { diag('manifest 必须是 JSON 对象'); return out }
      let existing = null
      try { existing = typeof manifest.id === 'string' ? manifestOf(manifest.id) : null } catch { existing = null }
      out.enabled = !!(existing && existing.manifest.enabled !== false)
    } else if (src.type === 'installed') {
      let cur = null
      try { cur = manifestOf(src.id) } catch (e) { diag(e.message); return out }
      if (!cur) { diag('插件未安装：' + String(src.id).slice(0, 80)); return out }
      folder = cur.folder
      manifest = cur.manifest
      out.source = folder
      out.enabled = manifest.enabled !== false
    } else {
      diag('暂不支持的预检来源：' + src.type + '（仅支持本地目录 {type:"dir",path} 或已安装 {type:"installed",id}）')
      return out
    }
    const m = manifest
    out.id = typeof m.id === 'string' ? m.id : ''
    out.name = typeof m.name === 'string' && m.name ? m.name : out.id
    out.version = m.version ?? 1
    out.kind = typeof m.kind === 'string' ? m.kind : ''
    out.description = typeof m.description === 'string' ? m.description : ''
    if (!out.id || !PLUGIN_ID.test(out.id) || out.id.includes('..')) { diag('插件 ID 无效'); return out }
    if (!out.kind) { diag('插件清单缺少 kind'); return out }
    if (out.kind === 'instructions') {
      out.executable = false
      const v = validateInstructionFolder(folder, m)
      for (const d of v.diagnostics) diag(d.message)
      out.contributions = v.instructions.map((p) => ({ kind: 'instructions', path: p }))
      out.canInstall = v.ok
      return out
    }
    // 旧包（可执行扩展）：沿用既有清单语义做只读诊断；不加载入口。
    out.executable = true
    if (m.scripts) diag('包含脚本字段（scripts），安装时需显式审批；预检不会执行')
    if (out.kind === 'mcp') {
      out.contributions = [{ kind: 'mcp', path: out.id }]
      if (!m.server || typeof m.server !== 'object') diag('MCP 清单缺少 server 配置')
    } else if (out.kind === 'hook') {
      if (m.runtime !== 'subprocess') diag('Hook 仅支持 subprocess 入口')
      if (typeof m.entry !== 'string' || !m.entry) diag('Hook 缺少入口 entry')
      else out.contributions = [{ kind: 'hook', path: m.entry }]
      if (!Array.isArray(m.events) || !m.events.length) diag('Hook 必须声明 events')
    } else if (out.kind === 'tool' || out.kind === 'node' || out.kind === 'flow') {
      if (m.runtime === 'flow') {
        out.contributions = [{ kind: 'tool', path: String(m.workflow || '') }]
        if (!m.workflow) diag('Flow 发布清单缺少 workflow')
      } else {
        const defs = Array.isArray(m.nodes) ? m.nodes : [{ key: m.key || m.id, entry: m.entry }]
        if (!defs.length) diag('清单没有可注册的节点/工具')
        for (const def of defs) {
          if (typeof def?.entry !== 'string' || !def.entry) diag('缺少入口 entry')
          else out.contributions.push({ kind: out.kind, path: def.entry })
        }
      }
    } else {
      diag('不支持的插件类型：' + out.kind)
    }
    out.canInstall = out.diagnostics.every((d) => !/缺少|无效|不支持|必须|仅支持/.test(d.message))
    return out
  }
  // 已启用且可用的声明式插件指令文件：只返回通过校验的条目；内容为数据（不得提升系统/工具权限）。
  function instructionFiles() {
    const out = []
    let total = 0
    const entries = registry.entries
      .filter((e) => e && e.kind === 'instructions' && e.enabled !== false && !e.error)
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    for (const e of entries) {
      let cur = null
      try { cur = manifestOf(e.id) } catch { cur = null }
      if (!cur || cur.manifest.kind !== 'instructions' || cur.manifest.enabled === false) continue
      const v = validateDeclarativeManifest(cur.manifest)
      if (!v.ok) continue
      for (const rel of v.instructions) {
        const r = readInstructionFile(cur.folder, rel)
        if (!r.ok) continue
        if (total + r.size > INSTRUCTION_LIMITS.totalBytes) return out
        total += r.size
        out.push({ id: e.id, path: rel, content: r.content })
      }
    }
    return out
  }
  function manifestSummary(id) {
    let cur = null
    try { cur = manifestOf(id) } catch { cur = null }
    if (!cur) return {}
    const m = cur.manifest
    const kind = typeof m.kind === 'string' ? m.kind : ''
    const contributions = []
    const diagnostics = []
    if (kind === 'instructions') {
      const v = validateInstructionFolder(cur.folder, m)
      for (const d of v.diagnostics) diagnostics.push({ message: d.message })
      for (const p of v.instructions) contributions.push({ kind: 'instructions', path: p })
    } else {
      if (kind === 'mcp') contributions.push({ kind: 'mcp', path: m.id })
      else if (kind === 'hook') { if (m.entry) contributions.push({ kind: 'hook', path: m.entry }) }
      else {
        const defs = Array.isArray(m.nodes) ? m.nodes : [{ entry: m.entry }]
        for (const def of defs) if (def && def.entry) contributions.push({ kind, path: def.entry })
      }
      if (m.scripts) diagnostics.push({ message: '包含脚本字段（scripts），安装时需显式审批' })
    }
    return {
      name: typeof m.name === 'string' && m.name ? m.name : id,
      version: m.version ?? 1,
      description: typeof m.description === 'string' ? m.description : '',
      schemaVersion: m.schemaVersion ?? null,
      scope: kind === 'instructions' ? PLUGIN_SCOPE : (typeof m.scope === 'string' ? m.scope : null),
      contributions, diagnostics,
      executable: kind !== 'instructions',
    }
  }
  return {
    list: () => registry.entries.map((e) => ({ ...e, ...manifestSummary(e.id), ...(readMeta()[e.id] || {}) })),
    inspect: (id) => manifestOf(id),
    preview, instructionFiles,
    install, setEnabled, rollback, uninstall,
    index: PLUGIN_INDEX,
  }
}
