import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import {
  resolveProjectRules,
  validateProjectSettings,
  DEFAULT_MAX_INSTRUCTION_CHARS,
  MAX_INSTRUCTION_CHARS,
  THINKING_LEVELS,
} from '../packages/coding-agent/src/core/workbench/project-rules.mjs'

let pass = 0
const src = (value) => (typeof value === 'string' ? value : value?.source || '')
const ok = (name, condition, detail = '') => {
  assert.ok(condition, name + (detail ? ': ' + JSON.stringify(detail) : ''))
  pass++
  console.log('  ✓', name)
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-rules-'))
const home = path.join(root, 'home')
const project = path.join(root, 'project')
const other = path.join(root, 'other')
const outside = path.join(root, 'outside')
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const settings = (file, value) => write(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
for (const dir of [home, project, other, outside]) fs.mkdirSync(dir, { recursive: true })
write(path.join(other, 'AGENTS.md'), 'OTHER_PROJECT_SECRET')
write(path.join(outside, 'AGENTS.md'), 'OUTSIDE_SECRET')
write(path.join(outside, 'settings.json'), JSON.stringify({ version: 1, outputStyle: 'OUTSIDE_STYLE' }))

try {
  // Whitelist, precedence, and source labels.
  settings(path.join(project, '.wyrm/settings.json'), {
    version: 1,
    outputStyle: 'project style',
    defaultThinking: 'high',
    context: { maxInstructionChars: 4096 },
  })
  settings(path.join(project, '.wyrm/settings.local.json'), { outputStyle: 'local style' })
  write(path.join(project, 'AGENTS.md'), 'ROOT_RULE')
  let result = resolveProjectRules({
    root: project,
    cwd: project,
    home,
    enabled: true,
    globalSettings: { outputStyle: 'global style', defaultThinking: 'low', concurrency: 9, mode: 'full' },
    preferences: {},
  })
  ok('project settings apply over global with field sources',
    result.values.outputStyle === 'local style' && src(result.sources.outputStyle) === 'project-local' && result.sources.outputStyle.path.endsWith('.wyrm/settings.local.json') &&
    result.values.defaultThinking === 'high' && src(result.sources.defaultThinking) === 'project' && result.sources.defaultThinking.path.endsWith('.wyrm/settings.json') &&
    result.values.context.maxInstructionChars === 4096 && src(result.sources['context.maxInstructionChars']) === 'project')
  ok('whitelist ignores unrelated global settings without diagnostics',
    result.diagnostics.length === 0 && !('mode' in result.values) && !('concurrency' in result.values), result.diagnostics)
  ok('root AGENTS injected with exact content and source',
    result.agentsFiles.length === 1 && result.agentsFiles[0].content === 'ROOT_RULE' &&
    result.files.some((f) => f.kind === 'rule' && f.status === 'loaded' && f.chars === 'ROOT_RULE'.length))

  result = resolveProjectRules({ root: project, cwd: project, home, enabled: true, preferences: { outputStyle: 'session style', thinkingLevel: 'minimal', context: { maxInstructionChars: 3000 } } })
  ok('session preferences win for every implemented field',
    result.values.outputStyle === 'session style' && result.values.defaultThinking === 'minimal' &&
    result.values.context.maxInstructionChars === 3000 &&
    result.sources.outputStyle === 'session' && result.sources.defaultThinking === 'session' &&
    result.sources['context.maxInstructionChars'] === 'session')

  settings(path.join(project, '.wyrm/settings.json'), { version: 1, outputStyle: 'project style', context: { maxInstructionChars: 4096 } })
  result = resolveProjectRules({ root: project, cwd: project, home, enabled: true, globalSettings: { outputStyle: 'global', defaultThinking: 'low', context: { maxInstructionChars: 12000 } } })
  ok('global fallback and default budget are explicit',
    result.values.outputStyle === 'local style' && result.sources.defaultThinking === 'global' &&
    result.values.defaultThinking === 'low' && result.values.context.maxInstructionChars === 4096)
  const defaults = resolveProjectRules({})
  ok('empty input yields safe defaults',
    defaults.values.outputStyle === '' && defaults.values.defaultThinking === 'medium' &&
    defaults.values.context.maxInstructionChars === DEFAULT_MAX_INSTRUCTION_CHARS &&
    defaults.budget.used === 0 && defaults.budget.max === DEFAULT_MAX_INSTRUCTION_CHARS &&
    defaults.agentsFiles.length === 0)

  // Thinking adaptation.
  result = resolveProjectRules({ root: project, cwd: project, enabled: true, preferences: { thinkingLevels: ['low', 'high'] } })
  ok('unsupported thinking clamps upward first', result.values.defaultThinking === 'high', result.values)
  result = resolveProjectRules({ root: project, cwd: project, enabled: true, preferences: { thinkingLevels: ['low', 'high'], thinkingLevel: 'max' } })
  ok('explicit session thinking clamps to nearest supported lower level', result.values.defaultThinking === 'high' && result.sources.defaultThinking === 'session')
  result = resolveProjectRules({ root: project, cwd: project, enabled: true, preferences: { efforts: ['off'] } })
  ok('non-reasoning model only exposes off', result.values.defaultThinking === 'off')
  result = resolveProjectRules({ root: project, cwd: project, enabled: true, preferences: { thinkingLevels: ['low', 'medium', 'high'], thinkingLevel: 'medium' } })
  ok('supported explicit session thinking is preserved', result.values.defaultThinking === 'medium')

  // Unknown fields, invalid values and invalid JSON are diagnosed without leaking values.
  const secret = 'SECRET_DO_NOT_ECHO_7f2b'
  settings(path.join(project, '.wyrm/settings.json'), {
    version: 1,
    outputStyle: 'ok style',
    apiKey: secret,
    permissions: { write: true },
    hooks: { pre: secret },
    context: { maxInstructionChars: 2048, tokenBudget: 100 },
    defaultThinking: 'invalid_' + secret,
  })
  fs.rmSync(path.join(project, '.wyrm/settings.local.json'))
  result = resolveProjectRules({ root: project, cwd: project, enabled: true })
  const diagnosticsText = JSON.stringify(result.diagnostics)
  ok('valid fields still apply beside unknown fields', result.values.outputStyle === 'ok style' && result.values.context.maxInstructionChars === 2048)
  ok('unknown fields diagnosed without values', diagnosticsText.includes('apiKey') && diagnosticsText.includes('permissions') && diagnosticsText.includes('hooks') && diagnosticsText.includes('tokenBudget') && !diagnosticsText.includes(secret))
  ok('invalid thinking diagnosed without echoing value', diagnosticsText.includes('defaultThinking') && !diagnosticsText.includes('invalid_'))
  const beforeBroken = `{"version":1,"outputStyle":"${secret}"`
  settings(path.join(project, '.wyrm/settings.json'), beforeBroken)
  result = resolveProjectRules({ root: project, cwd: project, enabled: true })
  ok('malformed JSON does not apply or echo content', result.values.outputStyle === '' && !JSON.stringify(result).includes(secret) && result.diagnostics.some((d) => d.message.includes('JSON 解析失败')))
  ok('malformed settings file is left untouched', fs.readFileSync(path.join(project, '.wyrm/settings.json'), 'utf8') === beforeBroken)
  settings(path.join(project, '.wyrm/settings.json'), { version: 2, outputStyle: 'must not apply' })
  result = resolveProjectRules({ root: project, cwd: project, enabled: true })
  ok('future version ignored as a whole', result.values.outputStyle === '' && result.diagnostics.some((d) => d.message.includes('version: 1')))
  settings(path.join(project, '.wyrm/settings.json'), { outputStyle: 'no version ok' })
  ok('missing version is treated as v1', resolveProjectRules({ root: project, cwd: project, enabled: true }).values.outputStyle === 'no version ok')

  // Instruction discovery, precedence, supplements, ordering, dedupe and project boundary.
  settings(path.join(project, '.wyrm/settings.json'), { version: 1 })
  fs.rmSync(path.join(project, 'AGENTS.md'))
  write(path.join(project, 'CLAUDE.md'), 'ROOT_CLAUDE')
  write(path.join(project, 'AGENTS.md'), 'ROOT_AGENTS')
  write(path.join(project, 'AGENTS.override.md'), 'ROOT_OVERRIDE')
  write(path.join(project, 'WYRM.md'), 'ROOT_WYRM')
  write(path.join(project, '.wyrm/WYRM.md'), 'ROOT_DOT_WYRM')
  write(path.join(project, 'nested/deep/AGENTS.md'), 'DEEP_AGENTS')
  write(path.join(project, 'nested/AGENTS.md'), 'NESTED_AGENTS')
  write(path.join(project, 'nested/CLAUDE.md'), 'NESTED_CLAUDE_ONLY_IGNORED')
  write(path.join(project, 'nested/WYRM.md'), 'NESTED_WYRM')
  write(path.join(project, 'nested/deep/.wyrm/WYRM.md'), 'DEEP_DOT_WYRM')
  write(path.join(home, 'WYRM.md'), 'GLOBAL_WYRM')
  const plugin = [
    { id: 'zeta', path: 'rules.md', content: 'PLUGIN_ZETA' },
    { id: 'disabled', path: 'rules.md', content: 'PLUGIN_DISABLED', enabled: false },
  ]
  result = resolveProjectRules({ root: project, cwd: path.join(project, 'nested/deep'), home, enabled: true, pluginInstructions: plugin })
  const order = result.agentsFiles.map((f) => f.content)
  ok('plugins, generic rules root→cwd, project WYRM supplements, then global',
    JSON.stringify(order) === JSON.stringify(['PLUGIN_ZETA', 'ROOT_OVERRIDE', 'NESTED_AGENTS', 'DEEP_AGENTS', 'ROOT_WYRM', 'ROOT_DOT_WYRM', 'GLOBAL_WYRM']), order)
  ok('files and injected paths are readable relative names',
    result.agentsFiles.map((f) => f.path).join(',') === 'plugin:zeta/rules.md,AGENTS.override.md,nested/AGENTS.md,nested/deep/AGENTS.md,WYRM.md,.wyrm/WYRM.md,WYRM_HOME/WYRM.md' &&
    result.files.some((f) => f.kind === 'settings' && f.path === '.wyrm/settings.json') &&
    !JSON.stringify({ files: result.files, agentsFiles: result.agentsFiles, sources: result.sources, diagnostics: result.diagnostics }).includes(project), result.agentsFiles.map((f) => f.path))
  ok('one general file per directory and other project never loaded',
    !order.includes('ROOT_CLAUDE') && !order.includes('ROOT_AGENTS') && !order.includes('NESTED_CLAUDE_ONLY_IGNORED') && !order.includes('NESTED_WYRM') && !order.includes('DEEP_DOT_WYRM') && !order.includes('OTHER_PROJECT_SECRET') && !order.includes('OUTSIDE_SECRET'))
  ok('plugin path is virtual and provenance is labelled',
    result.agentsFiles[0].path === 'plugin:zeta/rules.md' && result.files.some((f) => f.kind === 'plugin' && f.path === 'plugin:zeta/rules.md') &&
    result.files.some((f) => f.kind === 'global-rule' && f.path === 'WYRM_HOME/WYRM.md') && result.agentsFiles.find((f) => f.content === 'GLOBAL_WYRM')?.path === 'WYRM_HOME/WYRM.md')
  ok('budget counts exactly injected characters',
    result.budget.used === order.reduce((n, text) => n + Array.from(text).length, 0) && result.budget.max === DEFAULT_MAX_INSTRUCTION_CHARS)

  // Identical content from a plugin and a project file is injected once (combined budget/dedupe).
  result = resolveProjectRules({ root: project, cwd: path.join(project, 'nested/deep'), home, enabled: true, pluginInstructions: [{ id: 'same', path: 'rules.md', content: 'ROOT_OVERRIDE' }] })
  ok('duplicate content across plugin and project is injected once',
    result.agentsFiles.filter((f) => f.content === 'ROOT_OVERRIDE').length === 1 &&
    result.files.some((f) => f.kind === 'rule' && f.status === 'duplicate' && f.chars === 0))

  // Duplicate real path via inside-root symlink is only injected once.
  fs.rmSync(path.join(project, 'nested', 'AGENTS.md'))
  fs.symlinkSync(path.join(project, 'WYRM.md'), path.join(project, 'nested', 'AGENTS.md'))
  result = resolveProjectRules({ root: project, cwd: path.join(project, 'nested'), home, enabled: true })
  const wyrmCount = result.agentsFiles.filter((f) => f.content === 'ROOT_WYRM').length
  ok('inside-root duplicate symlink is not injected twice',
    wyrmCount === 1 && result.files.some((f) => f.status === 'duplicate'))

  // Cross-root symlinks must never be followed.
  fs.rmSync(path.join(project, 'nested', 'AGENTS.md'))
  fs.symlinkSync(path.join(other, 'AGENTS.md'), path.join(project, 'nested', 'AGENTS.md'))
  fs.symlinkSync(path.join(outside, 'settings.json'), path.join(project, '.wyrm/settings.local.json'))
  result = resolveProjectRules({ root: project, cwd: path.join(project, 'nested'), home, enabled: true })
  ok('cross-root rule and settings symlinks blocked',
    !result.agentsFiles.some((f) => f.content.includes('OUTSIDE') || f.content.includes('OTHER_PROJECT')) &&
    result.diagnostics.some((d) => d.message.includes('符号链接')) &&
    result.values.outputStyle === '')
  const linkedCwd = path.join(root, 'cwd-link')
  fs.symlinkSync(other, linkedCwd)
  result = resolveProjectRules({ root: project, cwd: linkedCwd, enabled: true })
  ok('cwd escaping root is unsupported and reads no project rules',
    result.agentsFiles.length === 0 && !result.files.some((f) => f.kind === 'rule') &&
    result.diagnostics.some((d) => d.message.includes('不在已授权项目根内')))

  // Disabled policy: no project or plugin reads at all, even malformed config.
  settings(path.join(project, '.wyrm/settings.json'), '{bad json ' + secret)
  result = resolveProjectRules({ root: project, cwd: project, home, enabled: false, pluginInstructions: plugin })
  ok('disabled does not read settings, rules, plugins or global rules',
    result.agentsFiles.length === 0 && result.files.length === 0 && result.diagnostics.length === 0 &&
    result.values.outputStyle === '' && result.budget.used === 0)
  ok('disabled never echoes project content', !JSON.stringify(result).includes(secret))

  // Missing/invalid root and home symlink boundaries.
  result = resolveProjectRules({ root: path.join(root, 'does-not-exist'), cwd: project, enabled: true })
  ok('missing root is reported without fallback', result.agentsFiles.length === 0 && result.diagnostics.some((d) => d.message.includes('项目根不可用')))
  settings(path.join(project, '.wyrm/settings.json'), { version: 1 })
  const homeLink = path.join(root, 'home-link')
  fs.mkdirSync(homeLink)
  fs.symlinkSync(path.join(outside, 'AGENTS.md'), path.join(homeLink, 'WYRM.md'))
  result = resolveProjectRules({ root: project, cwd: project, home: homeLink, enabled: true })
  ok('global WYRM.md symlink outside WYRM_HOME is blocked', !result.agentsFiles.some((f) => f.content === 'OUTSIDE_SECRET') && result.diagnostics.some((d) => d.message.includes('授权项目之外')))

  // Budget truncation is bounded, explained, and safe at code point boundaries.
  const small = path.join(root, 'small')
  fs.mkdirSync(small)
  settings(path.join(small, '.wyrm/settings.json'), { version: 1, context: { maxInstructionChars: 1024 } })
  const emoji = '😀'
  write(path.join(small, 'AGENTS.md'), emoji.repeat(1200))
  write(path.join(small, 'WYRM.md'), 'SECOND')
  write(path.join(small, 'nested/AGENTS.md'), 'THIRD')
  result = resolveProjectRules({ root: small, cwd: path.join(small, 'nested'), home, enabled: true })
  ok('budget truncates at character boundary and explains overage',
    result.budget.max === 1024 && result.budget.used === 1024 && result.agentsFiles.length === 1 &&
    Array.from(result.agentsFiles[0].content).length === 1024 && result.agentsFiles[0].content === emoji.repeat(1024) &&
    result.files.some((f) => f.status === 'truncated') && result.files.some((f) => f.status === 'skipped') &&
    result.diagnostics.some((d) => d.message.includes('超出规则预算')))
  result = resolveProjectRules({ root: small, cwd: path.join(small, 'nested'), home, enabled: true, pluginInstructions: [{ id: 'big', path: 'rules.md', content: 'P'.repeat(2000) }] })
  ok('plugin instructions consume the same bounded budget',
    result.budget.used === 1024 && result.agentsFiles[0].path === 'plugin:big/rules.md' &&
    Array.from(result.agentsFiles[0].content).length === 1024 && result.files.find((f) => f.kind === 'plugin').status === 'truncated')

  // Schema accepts editor usage and agrees with runtime validation on every field constraint.
  const require = createRequire(import.meta.url)
  const Ajv2020 = require('ajv/dist/2020.js')
  const schema = JSON.parse(fs.readFileSync(new URL('../schemas/project-settings.schema.json', import.meta.url), 'utf8'))
  const ajv = new Ajv2020({ allErrors: true, strict: false })
  const validate = ajv.compile(schema)
  const validCases = [
    {},
    { version: 1 },
    { $schema: schema.$id, version: 1, outputStyle: '简洁', defaultThinking: 'high', context: { maxInstructionChars: 1024 } },
    { version: 1, outputStyle: emoji.repeat(4096), defaultThinking: 'max', context: { maxInstructionChars: 65536 } },
  ]
  for (const value of validCases) ok('schema accepts valid settings', validate(value) === true && validateProjectSettings(value).diagnostics.length === 0)
  const invalidCases = [
    { version: 2 }, { outputStyle: 3 }, { outputStyle: emoji.repeat(4097) }, { defaultThinking: 'ultra' },
    { context: { maxInstructionChars: 1023 } }, { context: { maxInstructionChars: 65537 } }, { context: { maxInstructionChars: 1024.5 } },
    { context: 'large' }, { permissions: { write: true } }, { context: { extra: 1 } }, { $schema: 1 },
  ]
  for (const value of invalidCases) {
    const runtime = validateProjectSettings(value)
    const runtimeRejected = runtime.diagnostics.length > 0 && runtime.valid === (value.version === undefined || value.version === 1)
    ok('schema and runtime reject ' + JSON.stringify(value).slice(0, 70), validate(value) === false && runtimeRejected, { schema: validate.errors?.[0], runtime })
  }
  ok('thinking levels match schema enum and runtime enum',
    JSON.stringify(schema.properties.defaultThinking.enum) === JSON.stringify(THINKING_LEVELS) &&
    schema.properties.context.properties.maxInstructionChars.minimum === 1024 &&
    schema.properties.context.properties.maxInstructionChars.maximum === MAX_INSTRUCTION_CHARS)
  ok('all tests completed', pass > 30)
  console.log(`\nproject-rules: ${pass} checks passed`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
