// 路径语义纯函数（经典脚本，先于 session-ui.js 加载；也可在 node vm 里直接测试）。
// winPaths=true 表示目标环境是 Windows：'\' 与 '/' 等价、盘符大小写不敏感。
function wyrmNormPath(p, winPaths) {
  const v = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '')
  return (winPaths ? v.toLowerCase() : v) || '/'
}
function wyrmSamePath(a, b, winPaths) {
  return wyrmNormPath(a, winPaths) === wyrmNormPath(b, winPaths)
}
function wyrmWithinBase(p, base, winPaths) {
  if (!base) return true
  const b = wyrmNormPath(base, winPaths), c = wyrmNormPath(p, winPaths)
  return c === b || c.startsWith(b === '/' ? '/' : b + '/')
}
function wyrmJoinDir(base, name, winPaths) {
  return winPaths ? String(base).replace(/[\\/]+$/, '') + '\\' + name : (base === '/' ? '' : base) + '/' + name
}
