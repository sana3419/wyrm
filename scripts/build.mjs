import "./brand.mjs"
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
for (const pkg of ['schema', 'telemetry', 'tui', 'mcp', 'ai', 'agent', 'coding-agent']) {
  const dir = path.resolve('packages', pkg)
  // Avoid stale compiled entry points when a module is removed.
  fs.rmSync(path.join(dir, 'dist'), { recursive: true, force: true })
  execFileSync(
    process.execPath,
    ['node_modules/typescript/bin/tsc', '--project', path.join(dir, 'tsconfig.json')],
    { stdio: 'inherit' },
  )
  fs.cpSync(path.join(dir, 'src'), path.join(dir, 'dist'), {
    recursive: true,
    filter: (p) => !p.endsWith('.ts'),
  })
}
fs.chmodSync('packages/coding-agent/dist/cli.js', 0o755)
