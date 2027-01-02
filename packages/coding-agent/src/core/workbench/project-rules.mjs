// Local, read-only resolution of project settings and instruction files.
// No shell, MCP, credentials, hooks, or executable project configuration are read here.
import fs from 'node:fs'
import path from 'node:path'

export const PROJECT_SETTINGS_VERSION = 1
export const THINKING_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
export const MIN_INSTRUCTION_CHARS = 1024
export const MAX_INSTRUCTION_CHARS = 65536
export const DEFAULT_MAX_INSTRUCTION_CHARS = 16384
const MAX_OUTPUT_STYLE_CHARS = 4096
const MAX_SETTINGS_BYTES = 64 * 1024
const RULE_FILES = ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md']
const SUPPLEMENT_FILES = ['WYRM.md', path.join('.wyrm', 'WYRM.md')]
const DEFAULT_VALUES = Object.freeze({ outputStyle: '', defaultThinking: 'medium', context: Object.freeze({ maxInstructionChars: DEFAULT_MAX_INSTRUCTION_CHARS }) })

const plain = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const charCount = (text) => Array.from(text).length
const clip = (text, count) => Array.from(text).slice(0, count).join('')
const stripBom = (text) => text.replace(/^\uFEFF/, '')
const validLevel = (level) => typeof level === 'string' && THINKING_LEVELS.includes(level)
const validBudget = (value) => Number.isInteger(value) && value >= MIN_INSTRUCTION_CHARS && value <= MAX_INSTRUCTION_CHARS
const validStyle = (value) => typeof value === 'string' && charCount(value) <= MAX_OUTPUT_STYLE_CHARS

export function isPathInside(root, candidate) {
  if (!root || !candidate) return false
  const relative = path.relative(root, candidate)
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
}

function canonicalDir(value) {
  if (typeof value !== 'string' || !value.trim() || !path.isAbsolute(value)) return null
  try {
    const real = fs.realpathSync(value)
    return fs.statSync(real).isDirectory() ? real : null
  } catch {
    return null
  }
}

function safeName(key) {
  return String(key).slice(0, 80).replace(/[\u0000-\u001f\u007f]/g, '?')
}

function issue(pathValue, message) {
  return { path: pathValue, message }
}

// Validate one project settings document. Unknown field values are never echoed.
export function validateProjectSettings(input, sourcePath = 'settings.json') {
  const diagnostics = []
  const values = {}
  if (!plain(input)) {
    return { values, diagnostics: [issue(sourcePath, '项目设置必须是 JSON 对象')], valid: false }
  }
  if (own(input, 'version') && input.version !== PROJECT_SETTINGS_VERSION) {
    return { values, diagnostics: [issue(sourcePath, '不支持的配置版本（仅支持 version: 1）')], valid: false }
  }
  const allowed = new Set(['$schema', 'version', 'outputStyle', 'defaultThinking', 'context'])
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) diagnostics.push(issue(sourcePath, '未知字段，未应用：' + safeName(key)))
  }
  if (own(input, '$schema') && typeof input.$schema !== 'string') diagnostics.push(issue(sourcePath, '$schema 必须是字符串'))
  if (own(input, 'outputStyle')) {
    if (validStyle(input.outputStyle)) values.outputStyle = input.outputStyle.trim()
    else diagnostics.push(issue(sourcePath, `outputStyle 必须是不超过 ${MAX_OUTPUT_STYLE_CHARS} 个字符的字符串`))
  }
  if (own(input, 'defaultThinking')) {
    if (validLevel(input.defaultThinking)) values.defaultThinking = input.defaultThinking
    else diagnostics.push(issue(sourcePath, 'defaultThinking 无效（可选：' + THINKING_LEVELS.join('、') + '）'))
  }
  if (own(input, 'context')) {
    const context = input.context
    if (!plain(context)) diagnostics.push(issue(sourcePath, 'context 必须是对象'))
    else {
      for (const key of Object.keys(context)) {
        if (key !== 'maxInstructionChars') diagnostics.push(issue(sourcePath, '未知字段，未应用：context.' + safeName(key)))
      }
      if (own(context, 'maxInstructionChars')) {
        if (validBudget(context.maxInstructionChars)) values.context = { maxInstructionChars: context.maxInstructionChars }
        else diagnostics.push(issue(sourcePath, `context.maxInstructionChars 必须是 ${MIN_INSTRUCTION_CHARS}–${MAX_INSTRUCTION_CHARS} 的整数`))
      }
    }
  }
  return { values, diagnostics, valid: true }
}

// Extract only v1 whitelisted global values; unrelated global settings are intentionally ignored.
function readGlobalSettings(settings, diagnostics) {
  const values = {}
  if (!plain(settings)) return values
  if (own(settings, 'outputStyle')) {
    if (validStyle(settings.outputStyle)) values.outputStyle = settings.outputStyle.trim()
    else diagnostics.push(issue('global', '全局 outputStyle 无效，已忽略'))
  }
  if (own(settings, 'defaultThinking')) {
    if (validLevel(settings.defaultThinking)) values.defaultThinking = settings.defaultThinking
    else diagnostics.push(issue('global', '全局 defaultThinking 无效，已忽略'))
  }
  if (own(settings, 'context') && plain(settings.context) && own(settings.context, 'maxInstructionChars') && settings.context.maxInstructionChars != null) {
    if (validBudget(settings.context.maxInstructionChars)) values.context = { maxInstructionChars: settings.context.maxInstructionChars }
    else diagnostics.push(issue('global', '全局 context.maxInstructionChars 无效，已忽略'))
  }
  return values
}

function readPreferences(preferences, diagnostics) {
  const values = {}
  if (!plain(preferences)) return values
  if (own(preferences, 'outputStyle') && preferences.outputStyle != null) {
    if (validStyle(preferences.outputStyle)) values.outputStyle = preferences.outputStyle.trim()
    else diagnostics.push(issue('session', '会话 outputStyle 无效，已忽略'))
  }
  if (own(preferences, 'thinkingLevel') && preferences.thinkingLevel != null && preferences.thinkingLevel !== 'inherit' && preferences.thinkingLevel !== '') {
    if (validLevel(preferences.thinkingLevel)) values.defaultThinking = preferences.thinkingLevel
    else diagnostics.push(issue('session', '会话 thinkingLevel 无效，已忽略'))
  }
  const budget = plain(preferences.context) && own(preferences.context, 'maxInstructionChars')
    ? preferences.context.maxInstructionChars
    : own(preferences, 'maxInstructionChars') ? preferences.maxInstructionChars : undefined
  if (budget !== undefined && budget !== null) {
    if (validBudget(budget)) values.context = { maxInstructionChars: budget }
    else diagnostics.push(issue('session', '会话 maxInstructionChars 无效，已忽略'))
  }
  return values
}

function supportedThinking(preferences) {
  if (!plain(preferences)) return null
  const candidates = [preferences.thinkingLevels, preferences.supportedThinkingLevels, preferences.modelEfforts, preferences.efforts, preferences.availableEfforts, preferences.model?.efforts, preferences.model?.thinkingLevels]
  const found = candidates.find((value) => Array.isArray(value))
  if (!found) return null
  const levels = found.filter(validLevel)
  return levels.length ? levels : null
}

function adaptThinking(requested, available) {
  if (!available || available.includes(requested)) return requested
  const index = THINKING_LEVELS.indexOf(requested)
  for (let i = index + 1; i < THINKING_LEVELS.length; i++) if (available.includes(THINKING_LEVELS[i])) return THINKING_LEVELS[i]
  for (let i = index - 1; i >= 0; i--) if (available.includes(THINKING_LEVELS[i])) return THINKING_LEVELS[i]
  return available[0]
}

function readBounded(file, byteLimit) {
  const fd = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(Math.max(0, byteLimit))
    let offset = 0
    while (offset < buffer.length) {
      const read = fs.readSync(fd, buffer, offset, buffer.length - offset, offset)
      if (!read) break
      offset += read
    }
    return buffer.subarray(0, offset)
  } finally {
    fs.closeSync(fd)
  }
}

// Resolve only within the allowed root; missing candidates return null, outside symlinks are blocked.
function inspectRuleFile(candidate, allowedRoot) {
  let link
  try { link = fs.lstatSync(candidate) } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    return { status: 'blocked', path: candidate, message: '无法访问规则文件' }
  }
  let real
  try { real = fs.realpathSync(candidate) } catch { return { status: 'blocked', path: candidate, message: '无法解析规则文件路径' } }
  if (!isPathInside(allowedRoot, real)) return { status: 'blocked', path: candidate, message: '符号链接指向授权项目之外，已跳过' }
  let stat
  try { stat = fs.statSync(real) } catch { return { status: 'blocked', path: candidate, message: '无法读取规则文件状态' } }
  if (!stat.isFile()) {
    if (link.isDirectory() || stat.isDirectory()) return null
    return { status: 'blocked', path: candidate, message: '规则路径不是普通文件，已跳过' }
  }
  return { status: 'ok', path: real, stat }
}

function addRuleContent({ pathValue, dedupeKey = pathValue, kind, content, seen, seenContent, files, diagnostics, agentsFiles, budget }) {
  const key = dedupeKey
  if (seen.has(key)) {
    files.push({ path: pathValue, kind, status: 'duplicate', chars: 0 })
    return
  }
  seen.add(key)
  const clean = stripBom(typeof content === 'string' ? content : '')
  if (!clean) {
    files.push({ path: pathValue, kind, status: 'empty', chars: 0 })
    return
  }
  if (clean.includes('\u0000')) {
    files.push({ path: pathValue, kind, status: 'invalid', chars: 0 })
    diagnostics.push(issue(pathValue, '规则不是有效文本，已跳过'))
    return
  }
  if (seenContent.has(clean)) {
    files.push({ path: pathValue, kind, status: 'duplicate', chars: 0 })
    return
  }
  seenContent.add(clean)
  const remaining = budget.max - budget.used
  if (remaining <= 0) {
    files.push({ path: pathValue, kind, status: 'skipped', chars: 0 })
    diagnostics.push(issue(pathValue, `超出规则预算（${budget.max} 字符），未加载`))
    return
  }
  const total = charCount(clean)
  const truncated = total > remaining
  const included = truncated ? clip(clean, remaining) : clean
  const chars = charCount(included)
  agentsFiles.push({ path: pathValue, content: included })
  budget.used += chars
  files.push({ path: pathValue, kind, status: truncated ? 'truncated' : 'loaded', chars })
  if (truncated) diagnostics.push(issue(pathValue, `超出规则预算（${budget.max} 字符），已截断`))
}

function addRuleFile(candidate, allowedRoot, kind, context, displayPath) {
  const found = inspectRuleFile(candidate, allowedRoot)
  if (!found) return
  if (found.status !== 'ok') {
    context.files.push({ path: displayPath, kind, status: 'blocked', chars: 0 })
    context.diagnostics.push(issue(displayPath, found.message))
    return
  }
  if (context.seen.has(found.path)) {
    context.files.push({ path: displayPath, kind, status: 'duplicate', chars: 0 })
    return
  }
  const remaining = Math.max(0, context.budget.max - context.budget.used)
  // Reserve at most four UTF-8 bytes per remaining character. Reading a few extra bytes
  // lets the decoder finish the last sequence before we apply the character budget.
  const byteLimit = remaining > 0 ? Math.min(found.stat.size, remaining * 4 + 4) : 0
  let content = ''
  if (byteLimit > 0) {
    try { content = new TextDecoder('utf-8').decode(readBounded(found.path, byteLimit)) }
    catch {
      context.files.push({ path: displayPath, kind, status: 'blocked', chars: 0 })
      context.diagnostics.push(issue(displayPath, '无法读取规则文件'))
      return
    }
  } else if (found.stat.size > 0) {
    addRuleContent({ ...context, pathValue: displayPath, dedupeKey: found.path, kind, content: 'x' })
    return
  }
  addRuleContent({ ...context, pathValue: displayPath, dedupeKey: found.path, kind, content })
}

function readProjectSettings(file, allowedRoot, kind, source, context, displayPath) {
  const found = inspectRuleFile(file, allowedRoot)
  if (!found) return
  if (found.status !== 'ok') {
    context.files.push({ path: displayPath, kind, status: 'blocked', chars: 0 })
    context.diagnostics.push(issue(displayPath, found.message))
    return
  }
  if (context.seen.has(found.path)) {
    context.files.push({ path: displayPath, kind, status: 'duplicate', chars: 0 })
    return
  }
  context.seen.add(found.path)
  if (found.stat.size > MAX_SETTINGS_BYTES) {
    context.files.push({ path: displayPath, kind, status: 'invalid', chars: 0 })
    context.diagnostics.push(issue(displayPath, '配置文件过大，未读取'))
    return
  }
  let raw
  try { raw = new TextDecoder('utf-8').decode(readBounded(found.path, MAX_SETTINGS_BYTES)) }
  catch {
    context.files.push({ path: displayPath, kind, status: 'invalid', chars: 0 })
    context.diagnostics.push(issue(displayPath, '无法读取配置文件'))
    return
  }
  let parsed
  try { parsed = JSON.parse(stripBom(raw)) }
  catch {
    // Do not echo parser excerpts: they may contain private or unknown field values.
    context.files.push({ path: displayPath, kind, status: 'invalid', chars: 0 })
    context.diagnostics.push(issue(displayPath, 'JSON 解析失败，未应用该文件'))
    return
  }
  const result = validateProjectSettings(parsed, displayPath)
  context.diagnostics.push(...result.diagnostics)
  context.files.push({ path: displayPath, kind, status: result.valid ? 'loaded' : 'invalid', chars: result.valid ? charCount(stripBom(raw)) : 0 })
  if (!result.valid) return
  if (own(result.values, 'outputStyle')) { context.values.outputStyle = result.values.outputStyle; context.sources.outputStyle = { source, kind: source, path: displayPath } }
  if (own(result.values, 'defaultThinking')) { context.values.defaultThinking = result.values.defaultThinking; context.sources.defaultThinking = { source, kind: source, path: displayPath } }
  if (result.values.context && own(result.values.context, 'maxInstructionChars')) {
    context.values.context.maxInstructionChars = result.values.context.maxInstructionChars
    context.sources['context.maxInstructionChars'] = { source, kind: source, path: displayPath }
  }
}

export function resolveProjectRules(options = {}) {
  const diagnostics = []
  const files = []
  const agentsFiles = []
  const values = {
    outputStyle: DEFAULT_VALUES.outputStyle,
    defaultThinking: DEFAULT_VALUES.defaultThinking,
    context: { maxInstructionChars: DEFAULT_VALUES.context.maxInstructionChars },
  }
  const sources = { outputStyle: 'default', defaultThinking: 'default', 'context.maxInstructionChars': 'default' }

  const apply = (patch, source) => {
    if (own(patch, 'outputStyle')) { values.outputStyle = patch.outputStyle; sources.outputStyle = source }
    if (own(patch, 'defaultThinking')) { values.defaultThinking = patch.defaultThinking; sources.defaultThinking = source }
    if (patch.context && own(patch.context, 'maxInstructionChars')) {
      values.context.maxInstructionChars = patch.context.maxInstructionChars
      sources['context.maxInstructionChars'] = source
    }
  }

  apply(readGlobalSettings(options.globalSettings, diagnostics), 'global')
  const preferences = readPreferences(options.preferences, diagnostics)
  const enabled = options.enabled === true
  const root = canonicalDir(options.root)
  const cwd = canonicalDir(options.cwd ?? options.root)
  const home = canonicalDir(options.home)
  const supported = !!root && !!cwd && isPathInside(root, cwd)

  if (enabled) {
    if (!root) diagnostics.push(issue('project', '项目根不可用'))
    else if (!cwd) diagnostics.push(issue('cwd', '当前工作目录不可用'))
    else if (!supported) diagnostics.push(issue('cwd', '当前工作目录不在已授权项目根内'))
  }

  const seen = new Set()
  const seenContent = new Set()
  const budget = { max: values.context.maxInstructionChars, used: 0 }
  const ruleContext = { seen, seenContent, files, diagnostics, agentsFiles, budget }

  if (enabled && supported) {
    const wyrm = path.join(root, '.wyrm')
    readProjectSettings(path.join(wyrm, 'settings.json'), root, 'settings', 'project', { ...ruleContext, values, sources }, '.wyrm/settings.json')
    readProjectSettings(path.join(wyrm, 'settings.local.json'), root, 'settings', 'project-local', { ...ruleContext, values, sources }, '.wyrm/settings.local.json')
    // Budget can be overridden by project settings; update the shared object for rule reads.
    budget.max = values.context.maxInstructionChars
  }

  // Session preferences are last and always win for implemented fields.
  apply(preferences, 'session')
  // A model may expose a narrower effort list; keep the session/default intent but clamp to a supported level.
  values.defaultThinking = adaptThinking(values.defaultThinking, supportedThinking(options.preferences))

  if (enabled && supported) {
    budget.max = values.context.maxInstructionChars
    budget.used = 0
    ruleContext.budget = budget

    // 1) Globally enabled, user-confirmed declarative plugin instructions (data only).
    if (Array.isArray(options.pluginInstructions)) {
      for (const item of options.pluginInstructions) {
        if (!plain(item)) {
          diagnostics.push(issue('plugin', '插件指令条目无效，已跳过'))
          continue
        }
        if (item.enabled === false) continue
        if (typeof item.id !== 'string' || !item.id.trim() || typeof item.path !== 'string' || typeof item.content !== 'string') {
          diagnostics.push(issue('plugin', '插件指令条目无效，已跳过'))
          continue
        }
        const id = safeName(item.id.trim()).replace(/[\\/]/g, '_')
        const rel = String(item.path).replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 200)
        addRuleContent({ ...ruleContext, pathValue: `plugin:${id}/${rel}`, kind: 'plugin', content: item.content })
      }
    } else if (options.pluginInstructions != null) {
      diagnostics.push(issue('plugin', '插件指令列表无效，已忽略'))
    }

    // 2) Authorized project root down to cwd. One general instruction file per directory.
    const relative = path.relative(root, cwd)
    const parts = relative ? relative.split(path.sep) : []
    const dirs = [root]
    for (let i = 0; i < parts.length; i++) dirs.push(path.join(root, ...parts.slice(0, i + 1)))
    for (const dir of dirs) {
      for (const name of RULE_FILES) {
        const candidate = path.join(dir, name)
        if (fs.existsSync(candidate)) {
          addRuleFile(candidate, root, 'rule', ruleContext, path.relative(root, candidate).split(path.sep).join('/'))
          break
        }
      }
    }
    // Project-level Wyrm supplements follow the root→cwd general chain.
    for (const name of SUPPLEMENT_FILES) addRuleFile(path.join(root, name), root, 'rule', ruleContext, name.split(path.sep).join('/'))

    // 3) Optional user-level WYRM rule, confined to WYRM_HOME and labelled separately.
    if (home) addRuleFile(path.join(home, 'WYRM.md'), home, 'global-rule', ruleContext, 'WYRM_HOME/WYRM.md')
  }

  budget.max = values.context.maxInstructionChars
  return { values, sources, files, diagnostics, budget: { used: budget.used, max: budget.max }, agentsFiles }
}
