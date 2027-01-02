import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const root = path.resolve(import.meta.dirname, '..')
const packages = ['schema', 'telemetry', 'tui', 'mcp', 'ai', 'agent', 'coding-agent']
const stage = fs.mkdtempSync(path.join(root, '.wyrm-build-'))
const installed = []
let preserve = false
try {
  // Finish all compilers and asset copies before touching the previous build.
  for (const pkg of packages) {
    const dir = path.join(root, 'packages', pkg)
    const out = path.join(stage, pkg)
    execFileSync(
      process.execPath,
      ['node_modules/typescript/bin/tsc', '--project', path.join(dir, 'tsconfig.json'), '--outDir', out],
      { cwd: root, stdio: 'inherit' },
    )
    fs.cpSync(path.join(dir, 'src'), out, {
      recursive: true,
      filter: (file) => !file.endsWith('.ts'),
    })
  }
  fs.chmodSync(path.join(stage, 'coding-agent/cli.js'), 0o755)
  fs.accessSync(path.join(stage, 'coding-agent/core/workbench/http.mjs'))
  // Build identity for the workbench snapshot: the frontend compares this with
  // its own version and warns once when the running server is an older build.
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
  fs.writeFileSync(
    path.join(stage, 'coding-agent/build-info.json'),
    JSON.stringify({ version, builtAt: Date.now() }, null, 2),
  )
  // 前端同样由构建注入版本，避免发布版本升级后写死常量造成前后端误报。
  fs.writeFileSync(path.join(root, 'public', 'wyrm-version.js'), 'window.WYRM_APP_VERSION = ' + JSON.stringify(version) + '\n')
  // JupyterLab-style terminal assets are bundled locally; no runtime CDN.
  const xtermDir = path.join(root, 'public', 'vendor', 'xterm')
  fs.mkdirSync(xtermDir, { recursive: true })
  fs.copyFileSync(path.join(root, 'node_modules/@xterm/xterm/lib/xterm.js'), path.join(xtermDir, 'xterm.js'))
  fs.copyFileSync(path.join(root, 'node_modules/@xterm/xterm/css/xterm.css'), path.join(xtermDir, 'xterm.css'))
  fs.copyFileSync(path.join(root, 'node_modules/@xterm/addon-fit/lib/addon-fit.js'), path.join(xtermDir, 'addon-fit.js'))
  await import('./brand.mjs')

  for (const pkg of packages) {
    const dest = path.join(root, 'packages', pkg, 'dist')
    const previous = fs.existsSync(dest) ? path.join(stage, pkg + '.previous') : null
    if (previous) fs.renameSync(dest, previous)
    installed.push({ pkg, dest, previous })
    fs.renameSync(path.join(stage, pkg), dest)
  }
} catch (error) {
  for (const { pkg, dest, previous } of installed.reverse()) {
    try {
      if (fs.existsSync(dest)) fs.renameSync(dest, path.join(stage, pkg))
      if (previous) fs.renameSync(previous, dest)
    } catch (rollbackError) {
      preserve = true
      console.error('无法自动恢复 ' + pkg + '，已保留构建目录 ' + stage, rollbackError)
    }
  }
  throw error
} finally {
  if (!preserve) fs.rmSync(stage, { recursive: true, force: true })
}
