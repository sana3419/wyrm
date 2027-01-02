// E：项目规则 / 有效配置的信任与策略入口（wyrm-foundation 底座 01）。
// 职责：项目根计算（本地最近 Git 根或当前选定 cwd）、用户授权存储（WYRM_HOME 用户数据区，按 environmentId::真实根隔离）、
// 白名单整形与 SDK 注入数据准备。规则文件的读取/合并/预算/来源/诊断由 R 的 project-rules.mjs 负责（不在此另起平行解析器）。
import fs from 'node:fs'
import path from 'node:path'

export const MAX_INSTRUCTION_DEFAULT = 16384
export const MAX_INSTRUCTION_MIN = 1024
export const MAX_INSTRUCTION_MAX = 65536
const TRUST_FILE = 'project-policy.json'
const TRUST_VERSION = 1
const WHITELIST_VALUE_KEYS = ['outputStyle', 'defaultThinking', 'context']
const THINK_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

// R 的解析器在启动时动态加载：未落地/缺失时本模块报告解析器未就绪（supported:true 但 reason 说明），
// 不会自行实现第二套解析逻辑，也不影响其他后端功能。
let resolveProjectRules = null
try {
  const mod = await import('./project-rules.mjs')
  if (typeof mod.resolveProjectRules === 'function') resolveProjectRules = mod.resolveProjectRules
} catch {}
// R 的项目记忆模块（独立模块；缺失时不影响规则解析，仅不注入记忆并在上下文解释中标注未就绪）。
let resolveProjectMemories = null
try {
  const mod = await import('./project-memory.mjs')
  if (typeof mod.resolveProjectMemories === 'function') resolveProjectMemories = mod.resolveProjectMemories
} catch {}
export function memoryResolverReady() { return typeof resolveProjectMemories === 'function' }

export function policyResolverReady() {
  return typeof resolveProjectRules === 'function'
}

export function clampInstructionChars(value, fallback = MAX_INSTRUCTION_DEFAULT) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isInteger(n)) return fallback
  if (n < MAX_INSTRUCTION_MIN || n > MAX_INSTRUCTION_MAX) return fallback
  return n
}

export function validInstructionChars(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= MAX_INSTRUCTION_MIN && value <= MAX_INSTRUCTION_MAX
}

// ── 授权存储（Wyrm 用户数据区；项目文件不能自授）──────────────────────────────
const trustPath = (home) => path.join(home, TRUST_FILE)
export const trustKey = (environmentId, root) => (environmentId || 'local') + '::' + root

function readTrust(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(trustPath(home), 'utf8'))
    if (raw && raw.version === TRUST_VERSION && raw.entries && typeof raw.entries === 'object' && !Array.isArray(raw.entries)) return raw
  } catch {}
  return { version: TRUST_VERSION, entries: {} }
}

function writeTrust(home, data) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const file = trustPath(home)
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

export function trustEntry(home, environmentId, root) {
  if (!home || !root) return null
  const t = readTrust(home)
  const key = trustKey(environmentId, root)
  const entry = t.entries[key]
  if (!entry || entry.enabled !== true) return null
  if (entry.root !== root || (entry.environmentId || 'local') !== (environmentId || 'local')) return null
  return entry
}

export function setTrust(home, { environmentId, root, enabled }) {
  const env = environmentId || 'local'
  const t = readTrust(home)
  const key = trustKey(env, root)
  if (enabled === true) t.entries[key] = { root, environmentId: env, enabled: true, updatedAt: Date.now() }
  else delete t.entries[key]
  writeTrust(home, t)
  return enabled === true
}

// ── 项目根（本地真实路径；最近 Git 根或当前选定 cwd 为界，不跨项目）──────────────
function isDir(p) {
  try { return fs.statSync(p).isDirectory() } catch { return false }
}

export function computeProjectRoot({ cwd, environmentId = 'local', home }) {
  const env = environmentId || 'local'
  if (env !== 'local') {
    return { supported: false, root: null, reason: '项目规则仅支持本机环境；远端运行环境暂不可用（不会读取或注入宿主机文件）' }
  }
  if (typeof cwd !== 'string' || !cwd || !path.isAbsolute(cwd)) {
    return { supported: false, root: null, reason: '工作目录无效，无法确定项目根' }
  }
  let real
  try { real = fs.realpathSync(cwd) } catch { return { supported: false, root: null, reason: '工作目录不存在或不可访问，无法确定项目根' } }
  if (!isDir(real)) return { supported: false, root: null, reason: '工作目录不是目录，无法确定项目根' }
  // 最近 Git 根（.git 目录或 worktree 的 .git 文件）；没有 Git 时以当前选定 cwd 为界。
  let root = real
  let dir = real
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) { root = dir; break }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  let homeReal = home
  try { homeReal = fs.realpathSync(home) } catch {}
  if (root === path.parse(root).root) return { supported: false, root: null, reason: '当前目录没有可靠的项目根（请选择项目目录）' }
  if (homeReal && (root === homeReal || root.startsWith(homeReal + path.sep))) {
    return { supported: false, root: null, reason: '当前目录位于 Wyrm 数据目录内，不是可靠的项目根' }
  }
  return { supported: true, root, reason: '' }
}

// ── 白名单值/来源/文件/诊断/预算整形（只回显白名单字段，不泄漏规则正文或未知字段值）──
export function globalWhitelist(globalSettings = {}) {
  const gs = globalSettings && typeof globalSettings === 'object' ? globalSettings : {}
  return {
    outputStyle: typeof gs.outputStyle === 'string' ? gs.outputStyle : '',
    defaultThinking: typeof gs.defaultThinking === 'string' && gs.defaultThinking ? gs.defaultThinking : 'medium',
    context: { maxInstructionChars: clampInstructionChars(gs.context?.maxInstructionChars, MAX_INSTRUCTION_DEFAULT) },
  }
}

function globalSources(globalSettings = {}) {
  const gs = globalSettings && typeof globalSettings === 'object' ? globalSettings : {}
  return {
    outputStyle: typeof gs.outputStyle === 'string' && gs.outputStyle.trim() ? 'global' : 'default',
    defaultThinking: typeof gs.defaultThinking === 'string' && gs.defaultThinking.trim() ? 'global' : 'default',
    'context.maxInstructionChars': gs.context && gs.context.maxInstructionChars != null ? 'global' : 'default',
  }
}

function pickSource(raw, keys, fallback) {
  if (!raw || typeof raw !== 'object') return fallback
  for (const key of keys) {
    const val = raw[key]
    if (typeof val === 'string' && val) return val.slice(0, 200)
    if (val && typeof val === 'object') {
      const source = typeof val.source === 'string' ? val.source : typeof val.kind === 'string' ? val.kind : ''
      const kind = typeof val.kind === 'string' ? val.kind : source
      const p = typeof val.path === 'string' ? val.path.slice(0, 400) : ''
      if (source || p) return { ...(source ? { source: source.slice(0, 40) } : {}), ...(kind ? { kind: kind.slice(0, 40) } : {}), ...(p ? { path: p } : {}) }
    }
  }
  return fallback
}

function normalizeValues(raw, globals) {
  const v = raw && typeof raw === 'object' ? raw : {}
  const outputStyle = typeof v.outputStyle === 'string' ? v.outputStyle : globals.outputStyle
  const defaultThinking = typeof v.defaultThinking === 'string' && v.defaultThinking ? v.defaultThinking : globals.defaultThinking
  const maxRaw = v.context && typeof v.context === 'object' && Object.hasOwn(v.context, 'maxInstructionChars')
    ? v.context.maxInstructionChars
    : Object.hasOwn(v, 'maxInstructionChars') ? v.maxInstructionChars : globals.context.maxInstructionChars
  const maxInstructionChars = clampInstructionChars(maxRaw, globals.context.maxInstructionChars)
  return { outputStyle, defaultThinking, context: { maxInstructionChars } }
}

function normalizeSources(raw, globals, values) {
  const fallback = globalSources(globals)
  const s = raw && typeof raw === 'object' ? raw : {}
  return {
    outputStyle: pickSource(s, ['outputStyle'], values.outputStyle === globals.outputStyle ? fallback.outputStyle : 'unknown'),
    defaultThinking: pickSource(s, ['defaultThinking'], values.defaultThinking === globals.defaultThinking ? fallback.defaultThinking : 'unknown'),
    'context.maxInstructionChars': pickSource(s, ['maxInstructionChars', 'context.maxInstructionChars', 'context'], values.context.maxInstructionChars === globals.context.maxInstructionChars ? fallback['context.maxInstructionChars'] : 'unknown'),
  }
}

function normalizeFiles(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const p = typeof item.path === 'string' ? item.path.slice(0, 400) : ''
    const kind = typeof item.kind === 'string' ? item.kind.slice(0, 40) : 'rule'
    const status = typeof item.status === 'string' ? item.status.slice(0, 40) : 'unknown'
    const chars = Number.isFinite(Number(item.chars)) && Number(item.chars) >= 0 ? Math.floor(Number(item.chars)) : 0
    if (!p) continue
    const title = typeof item.title === 'string' && item.title ? item.title.slice(0, 200) : ''
    out.push({ path: p, kind, status, chars, ...(title ? { title } : {}) })
  }
  return out
}

function normalizeDiagnostics(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (typeof item === 'string' && item) { out.push({ path: '', message: item.slice(0, 300) }); continue }
    if (!item || typeof item !== 'object') continue
    const message = typeof item.message === 'string' ? item.message.slice(0, 300) : ''
    if (!message) continue
    out.push({ path: typeof item.path === 'string' ? item.path.slice(0, 400) : '', message })
  }
  return out
}

function normalizeAgentsFiles(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    if (typeof item.path !== 'string' || typeof item.content !== 'string') continue
    if (!item.path || !item.content) continue
    out.push({ path: item.path.slice(0, 400), content: item.content })
  }
  return out
}

function normalizeBudget(raw, values) {
  const max = values.context.maxInstructionChars
  const usedRaw = raw && typeof raw === 'object' ? Number(raw.used) : NaN
  const used = Number.isFinite(usedRaw) && usedRaw >= 0 ? Math.floor(usedRaw) : 0
  return { used, max }
}

// 记忆解析结果归一：只保留元数据（items 不含 content），files 保留 path/kind/status/chars/title。
function normalizeMemory(raw, remaining) {
  const max = Math.max(0, Number.isInteger(remaining) ? remaining : 0)
  const items = []
  if (Array.isArray(raw?.items)) {
    for (const item of raw.items) {
      if (!item || typeof item !== 'object') continue
      const id = typeof item.id === 'string' ? item.id.slice(0, 80) : ''
      if (!id) continue
      items.push({
        id,
        title: typeof item.title === 'string' ? item.title.slice(0, 200) : '',
        chars: Number.isFinite(Number(item.chars)) && Number(item.chars) >= 0 ? Math.floor(Number(item.chars)) : 0,
        status: typeof item.status === 'string' ? item.status.slice(0, 20) : 'loaded',
      })
    }
  }
  const files = normalizeFiles(raw?.files).map((f) => ({ ...f, kind: 'memory' }))
  const diagnostics = normalizeDiagnostics(raw?.diagnostics)
  const agentsFiles = normalizeAgentsFiles(raw?.agentsFiles)
  const used = Number.isFinite(Number(raw?.budget?.used)) && Number(raw.budget.used) >= 0 ? Math.floor(Number(raw.budget.used)) : 0
  return { items, files, diagnostics, agentsFiles, budget: { used, max } }
}

// ── 解析入口（同步）────────────────────────────────────────────────────────
export function resolveProjectPolicy({ home, cwd, environmentId = 'local', preferences = {}, globalSettings = {}, pluginInstructions = [], enabled: enabledOverride = null } = {}) {
  const env = environmentId || 'local'
  const globals = globalWhitelist(globalSettings)
  const base = {
    root: null,
    environmentId: env,
    supported: false,
    enabled: false,
    reason: '',
    values: globals,
    sources: globalSources(globalSettings),
    files: [],
    diagnostics: [],
    budget: { used: 0, max: globals.context.maxInstructionChars },
    agentsFiles: [],
  }
  const rootInfo = computeProjectRoot({ cwd, environmentId: env, home })
  if (!rootInfo.supported) return { ...base, reason: rootInfo.reason }
  const root = rootInfo.root
  const enabled = enabledOverride === true ? true : enabledOverride === false ? false : !!trustEntry(home, env, root)
  if (!resolveProjectRules) {
    const reason = '项目规则解析器未就绪，暂无法读取项目规则与项目设置'
    return { ...base, root, supported: true, enabled: false, reason, diagnostics: [{ path: '', message: reason }] }
  }
  let raw
  try {
    raw = resolveProjectRules({
      root,
      cwd,
      home,
      enabled,
      globalSettings: globalSettings && typeof globalSettings === 'object' ? globalSettings : {},
      preferences: preferences && typeof preferences === 'object' ? preferences : {},
      pluginInstructions: Array.isArray(pluginInstructions) ? pluginInstructions : [],
    })
  } catch (error) {
    const reason = '项目规则解析失败：' + String(error?.message || error).slice(0, 200)
    return { ...base, root, supported: true, enabled, reason, diagnostics: [{ path: '', message: reason }] }
  }
  const values = normalizeValues(raw?.values, globals)
  const sources = normalizeSources(raw?.sources, globals, values)
  const files = normalizeFiles(raw?.files)
  const diagnostics = normalizeDiagnostics(raw?.diagnostics)
  const budget = normalizeBudget(raw?.budget, values)
  const ruleAgentsFiles = enabled ? normalizeAgentsFiles(raw?.agentsFiles) : []
  const reason = typeof raw?.reason === 'string' ? raw.reason.slice(0, 300) : ''
  // 项目记忆：仅项目已授权时读取并注入；与规则/插件共用 context.maxInstructionChars（规则优先，记忆用剩余预算）。
  const remaining = Math.max(0, budget.max - budget.used)
  let memory = { items: [], files: [], diagnostics: [], budget: { used: 0, max: remaining }, agentsFiles: [] }
  if (enabled) {
    if (!resolveProjectMemories) memory.diagnostics.push({ path: 'memory', message: '项目记忆模块未就绪，本次未加载记忆' })
    else {
      try {
        memory = normalizeMemory(resolveProjectMemories({ home, environmentId: env, root, enabled: true, maxChars: remaining }), remaining)
      } catch (error) {
        memory.diagnostics.push({ path: 'memory', message: '项目记忆读取失败：' + String(error?.message || error).slice(0, 160) })
      }
    }
  }
  const agentsFiles = [...ruleAgentsFiles, ...memory.agentsFiles]
  const allFiles = [...files, ...memory.files]
  const allDiagnostics = [...diagnostics, ...memory.diagnostics]
  return {
    root, environmentId: env, supported: true, enabled, reason, values, sources,
    files: allFiles, diagnostics: allDiagnostics, budget, agentsFiles,
    // 内部字段（publicPolicy 剔除）：规则预算/文件与记忆分别保留，供 context_usage 解释。
    rules: { files, diagnostics, budget, agentsFiles: ruleAgentsFiles },
    memory: { enabled, projectEnabled: enabled, budget: memory.budget, items: memory.items, files: memory.files, diagnostics: memory.diagnostics, agentsFiles: memory.agentsFiles },
  }
}

// 会话级解析：环境/目录/偏好取自会话；插件指令取自已启用且可用的声明式插件（B 的 instructionFiles）。
export function resolvePolicyForSession({ home, session, globalSettings = {}, plugins = null, thinkingLevels = null } = {}) {
  const environmentId = session?.environmentId || 'local'
  let pluginInstructions = []
  try {
    if (plugins && typeof plugins.instructionFiles === 'function') pluginInstructions = plugins.instructionFiles() || []
  } catch { pluginInstructions = [] }
  const preferences = { ...(session?.preferences || {}) }
  if (Array.isArray(thinkingLevels) && thinkingLevels.length) preferences.supportedThinkingLevels = thinkingLevels.slice()
  return resolveProjectPolicy({
    home,
    cwd: session?.cwd,
    environmentId,
    preferences,
    globalSettings,
    pluginInstructions,
  })
}

// 对外 API 响应：剔除内部注入用的 agentsFiles（规则正文不通过状态/错误回显）。
export function publicPolicy(policy) {
  const { agentsFiles: _agentsFiles, memory: _memory, rules: _rules, ...rest } = policy
  return rest
}

// 模型思考力度：会话显式偏好优先；否则用策略 defaultThinking（项目/本地/全局）；只取当前模型支持的级别。
export function pickThinkingLevel({ explicit, policyDefault, globalDefault, levels } = {}) {
  const supported = Array.isArray(levels) ? levels : []
  for (const candidate of [explicit, policyDefault, globalDefault]) {
    if (typeof candidate === 'string' && supported.includes(candidate)) return candidate
  }
  return undefined
}

export { THINK_LEVELS, WHITELIST_VALUE_KEYS }
