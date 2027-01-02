import assert from 'node:assert/strict'
import { compareVersions, githubUpdateInfo, checkAppUpdate } from '../packages/coding-agent/src/core/workbench/updates.mjs'

let pass = 0
const ok = async (name, fn) => {
  await fn()
  pass++
  console.log('  ✓', name)
}

await ok('语义版本比较识别补丁版本', () => {
  assert.ok(compareVersions('0.6.10', '0.6.2') > 0)
  assert.ok(compareVersions('v0.7.0', '0.6.2') > 0)
  assert.equal(compareVersions('0.6.2', '0.6.2'), 0)
})
await ok('预发布版本低于正式版', () => {
  assert.ok(compareVersions('0.7.0-beta.1', '0.7.0') < 0)
  assert.ok(compareVersions('0.7.0-beta.2', '0.7.0-beta.1') > 0)
})
await ok('从 package.json 提取 GitHub 更新源', () => {
  const info = githubUpdateInfo({ repository: { url: 'git+https://github.com/sana3419/wyrm.git' } })
  assert.deepEqual(info, {
    provider: 'github',
    owner: 'sana3419',
    repo: 'wyrm',
    releasesUrl: 'https://github.com/sana3419/wyrm/releases',
    latestApi: 'https://api.github.com/repos/sana3419/wyrm/releases/latest',
  })
})

const originalFetch = globalThis.fetch
const update = githubUpdateInfo({ repository: { url: 'https://github.com/sana3419/wyrm.git' } })
try {
  await ok('新 Release 返回可更新状态', async () => {
    globalThis.fetch = async () => ({
      status: 200,
      ok: true,
      json: async () => ({ tag_name: 'v0.7.0', body: '更新说明', html_url: 'https://github.com/sana3419/wyrm/releases/tag/v0.7.0', published_at: '2027-01-01T00:00:00Z' }),
    })
    const result = await checkAppUpdate({ version: '0.6.2', update })
    assert.equal(result.status, 'available')
    assert.equal(result.version, '0.7.0')
    assert.equal(result.notes, '更新说明')
  })
  await ok('相同或旧版本返回已是最新', async () => {
    globalThis.fetch = async () => ({ status: 200, ok: true, json: async () => ({ tag_name: 'v0.6.2' }) })
    const result = await checkAppUpdate({ version: '0.6.2', update })
    assert.equal(result.status, 'up-to-date')
  })
  await ok('没有 Release 与网络失败都有明确状态', async () => {
    globalThis.fetch = async () => ({ status: 404, ok: false })
    assert.equal((await checkAppUpdate({ version: '0.6.2', update })).status, 'no-release')
    globalThis.fetch = async () => { throw new Error('offline') }
    assert.equal((await checkAppUpdate({ version: '0.6.2', update })).status, 'error')
  })
} finally {
  globalThis.fetch = originalFetch
}

console.log(`\n结果: ${pass} 通过 / 0 失败`)
