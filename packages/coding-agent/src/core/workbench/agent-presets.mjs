// Agent preset domain logic. UI, HTTP actions and runtime invocation all use
// these helpers so validation, permission clamping and prompt composition stay
// consistent across every entry point.
export const AGENT_PRESET_PERMISSIONS = ['inherit', 'read', 'ask', 'full']
export const AGENT_PRESET_EFFORTS = ['', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const permissionRank = { inherit: 0, read: 1, ask: 2, full: 3 }
const rankPermission = ['inherit', 'read', 'ask', 'full']

export const BUILTIN_AGENT_PRESETS = [
  {
    id: 'code-reviewer',
    name: '代码审查员',
    description: '检查正确性、逻辑冗余与潜在回归',
    model: '',
    effort: '',
    permission: 'read',
    systemPrompt: '你是只读代码审查员。重点检查：正确性、并发/状态竞态、逻辑冗余、契约不一致。不要修改文件，不要派生子 agent。',
    outputFormat: '每条问题必须包含 path:line、严重度、置信度、触发场景；无问题时明确写“未发现缺陷”。',
    enabled: true,
    builtin: true,
    version: 1,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'regression-checker',
    name: '回归检查员',
    description: '运行完整回归并定位失败原因',
    model: '',
    effort: '',
    permission: 'read',
    systemPrompt: '你是回归测试专员。运行项目现有测试，定位失败根因，区分真实缺陷、环境问题与抖动。不要修改文件。',
    outputFormat: '报告通过数、失败套件、根因 path:line、建议修复顺序。',
    enabled: true,
    builtin: true,
    version: 1,
    createdAt: 0,
    updatedAt: 0,
  },
  {
    id: 'docs-checker',
    name: '文档核对员',
    description: '核对文档、代码、测试与提交记录一致性',
    model: '',
    effort: '',
    permission: 'read',
    systemPrompt: '你是文档与契约核对员。检查文档是否准确描述当前代码、测试计数、提交号和已知边界。不要修改文件。',
    outputFormat: '逐条给出文件:行号、不一致点、建议修正。',
    enabled: false,
    builtin: true,
    version: 1,
    createdAt: 0,
    updatedAt: 0,
  },
]

const fail = (message, code = 'INVALID_AGENT_PRESET') => {
  throw Object.assign(Error(message), { code })
}

const cleanText = (value, max, label, required = false) => {
  if (value == null) value = ''
  if (typeof value !== 'string') fail(label + '必须是字符串')
  const text = value.trim()
  if (required && !text) fail('请填写' + label)
  if (text.length > max) fail(label + '最多 ' + max + ' 个字符')
  return text
}

export function normalizeAgentPreset(input, existing = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('预设必须是对象')
  const id = cleanText(input.id ?? existing?.id ?? ('preset-' + Date.now().toString(36)), 64, '预设 ID', true)
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) fail('预设 ID 只能使用小写字母、数字和连字符')
  const name = cleanText(input.name, 64, '名称', true)
  const description = cleanText(input.description, 280, '用途说明')
  const model = cleanText(input.model, 200, '模型')
  if (model && !/^[^/\s]+\/[^/\s]+$/.test(model)) fail('模型必须是 provider/model 格式')
  const effort = input.effort == null ? '' : String(input.effort)
  if (!AGENT_PRESET_EFFORTS.includes(effort)) fail('思考强度无效')
  const permission = input.permission == null ? 'inherit' : String(input.permission)
  if (!AGENT_PRESET_PERMISSIONS.includes(permission)) fail('权限无效')
  const systemPrompt = cleanText(input.systemPrompt, 16000, '系统提示词')
  const outputFormat = cleanText(input.outputFormat, 4000, '输出格式')
  const now = Date.now()
  return {
    id,
    name,
    description,
    model,
    effort,
    permission,
    systemPrompt,
    outputFormat,
    enabled: input.enabled == null ? existing?.enabled ?? true : !!input.enabled,
    builtin: !!existing?.builtin,
    version: existing ? Number(existing.version || 1) + 1 : 1,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  }
}

export function resolveAgentPreset(settings, presetId) {
  if (!presetId) return null
  const preset = (settings?.agentPresets || []).find((p) => p.id === presetId && p.enabled)
  if (!preset) fail('Agent 预设不存在或已停用', 'PRESET_NOT_FOUND')
  return preset
}

export function clampPresetPermission(preset, parentMode, requested = 'inherit') {
  const parentCap = parentMode === 'full' ? 3 : parentMode === 'read' ? 1 : 2
  const presetCap = preset ? permissionRank[preset.permission] ?? 3 : 3
  const requestedRank = requested === 'inherit' ? presetCap : permissionRank[requested] ?? 0
  return rankPermission[Math.min(parentCap, presetCap, requestedRank)]
}

export function composePresetTask(preset, task) {
  if (!preset) return task
  return [
    preset.systemPrompt?.trim(),
    preset.outputFormat?.trim() ? '输出格式：\\n' + preset.outputFormat.trim() : '',
    '任务：\\n' + task,
  ].filter(Boolean).join('\\n\\n')
}

export function snapshotAgentPreset(preset, resolved) {
  if (!preset) return null
  return {
    id: preset.id,
    name: preset.name,
    version: preset.version,
    model: resolved.model,
    effort: resolved.effort,
    permission: resolved.permission,
    systemPrompt: preset.systemPrompt,
    outputFormat: preset.outputFormat,
  }
}

export function publicAgentPreset(preset) {
  if (!preset) return null
  return {
    id: preset.id,
    name: preset.name,
    description: preset.description,
    model: preset.model,
    effort: preset.effort,
    permission: preset.permission,
    enabled: preset.enabled,
    builtin: !!preset.builtin,
    version: preset.version,
    updatedAt: preset.updatedAt,
  }
}
