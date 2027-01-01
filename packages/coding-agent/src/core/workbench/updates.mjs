function parseVersion(value) {
  const match = String(value || '').trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/)
  if (!match) return null
  return {
    core: [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)],
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

function comparePrerelease(a, b) {
  if (!a.length && !b.length) return 0
  if (!a.length) return 1
  if (!b.length) return -1
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    if (a[index] === undefined) return -1
    if (b[index] === undefined) return 1
    if (a[index] === b[index]) continue
    const numericA = /^\d+$/.test(a[index])
    const numericB = /^\d+$/.test(b[index])
    if (numericA && numericB) return Number(a[index]) - Number(b[index])
    if (numericA !== numericB) return numericA ? -1 : 1
    return a[index] < b[index] ? -1 : 1
  }
  return 0
}

export function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return 0
  for (let index = 0; index < left.core.length; index++) {
    if (left.core[index] !== right.core[index]) return left.core[index] - right.core[index]
  }
  return comparePrerelease(left.prerelease, right.prerelease)
}

export function githubUpdateInfo(packageInfo) {
  const match = String(packageInfo?.repository?.url || '').match(/github\.com[/:]([^/\s]+)\/([^/\s#?]+)/i)
  if (!match) return null
  const owner = match[1]
  const repo = match[2].replace(/\.git$/i, '')
  if (!owner || !repo) return null
  return {
    provider: 'github',
    owner,
    repo,
    releasesUrl: `https://github.com/${owner}/${repo}/releases`,
    latestApi: `https://api.github.com/repos/${owner}/${repo}/releases/latest`,
  }
}

export async function checkAppUpdate({ version, update }) {
  if (!update?.latestApi) return { status: 'unsupported', message: '当前构建未配置更新源' }
  let response
  try {
    response = await fetch(update.latestApi, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Wyrm-Updater' },
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    return { status: 'error', message: '无法连接 GitHub 更新服务，请稍后重试' }
  }
  if (response.status === 404) return { status: 'no-release', message: '尚未发布 Release' }
  if (response.status === 403 || response.status === 429) {
    return { status: 'error', message: 'GitHub 更新服务请求受限，请稍后再试' }
  }
  if (!response.ok) return { status: 'error', message: '更新服务返回 HTTP ' + response.status }
  const release = await response.json().catch(() => null)
  const latest = String(release?.tag_name || '').replace(/^v/, '')
  if (!release || !parseVersion(latest)) return { status: 'error', message: '更新服务返回了无效版本' }
  if (compareVersions(latest, version) <= 0) {
    return { status: 'up-to-date', version: latest, message: '当前已是最新版本' }
  }
  return {
    status: 'available',
    version: latest,
    notes: String(release.body || '').slice(0, 20000),
    url: release.html_url || update.releasesUrl,
    publishedAt: release.published_at || null,
    message: '',
  }
}
