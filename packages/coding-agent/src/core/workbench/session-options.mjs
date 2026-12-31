// Resolve per-session overrides against global defaults. Explicit false is a
// real override; only missing/null means inherit. Callers always receive a copy.
export function resolveSessionOptions(session, defaults) {
  const p = session?.preferences || {}
  const pick = (key, fallback) => (Object.hasOwn(p, key) && p[key] != null ? p[key] : fallback)
  return {
    mode: pick('permissionMode', defaults.mode),
    write: pick('write', defaults.write),
    shell: pick('shell', defaults.shell),
    web: pick('web', defaults.web),
    allow: p.allow ?? defaults.allow,
    deny: p.deny ?? defaults.deny,
    thinkingLevel: p.thinkingLevel ?? undefined,
    outputStyle: p.outputStyle ?? undefined,
  }
}

export const permissionModes = ['ask', 'read', 'plan', 'full']

export function validateSessionPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('会话设置无效')
  const allowed = ['thinkingLevel', 'outputStyle', 'permissionMode', 'write', 'shell', 'web']
  for (const [key, value] of Object.entries(patch)) {
    if (!allowed.includes(key)) throw Error('不支持的会话设置：' + key)
    if (value == null) continue
    if (['write', 'shell', 'web'].includes(key)) {
      if (typeof value !== 'boolean') throw Error(key + ' 必须为布尔值')
    } else if (key === 'permissionMode') {
      if (!permissionModes.includes(value)) throw Error('权限模式无效')
    } else if (key === 'thinkingLevel') {
      if (!['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value)) throw Error('推理力度无效')
    } else if (key === 'outputStyle' && typeof value !== 'string') throw Error('输出风格无效')
  }
  return patch
}