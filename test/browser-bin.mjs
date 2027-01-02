// Shared Linux browser probe and dynamic port helper for browser-based tests.
// Missing Chrome is an explicit skip locally, but CI/formal acceptance must not count as green.
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
const DIRS = ['/usr/bin', '/usr/local/bin']

function executable(file) {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile() } catch { return false }
}

export function findLinuxBrowser() {
  if (process.platform !== 'linux') return null
  for (const dir of DIRS) {
    for (const name of NAMES) {
      const file = path.join(dir, name)
      if (executable(file)) return file
    }
  }
  for (const name of NAMES) {
    try {
      const found = spawnSync('which', [name], { encoding: 'utf8' })
      const file = found.status === 0 ? found.stdout.trim() : ''
      if (file && executable(file)) return file
    } catch {}
  }
  return null
}

export function requireBrowserOrSkip(label) {
  const bin = findLinuxBrowser()
  if (bin) return bin
  const formal = process.env.CI === 'true' || process.env.CI === '1' || process.env.WYRM_FORMAL_ACCEPTANCE === '1'
  const message = `[SKIP] ${label}: 未找到 Chrome/Chromium，浏览器验收未执行（不计为通过）`
  console.error(message)
  if (formal) {
    console.error('[FAIL] CI/正式验收要求浏览器，缺少浏览器不能计为通过')
    process.exit(2)
  }
  process.exit(0)
}

export async function freePorts(count = 1) {
  const servers = []
  try {
    for (let i = 0; i < count; i++) {
      const server = net.createServer()
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
      })
      servers.push(server)
    }
    return servers.map((server) => server.address().port)
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  }
}
