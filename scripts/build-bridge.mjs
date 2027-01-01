import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

// Build wyrm-bridge for all supported remote targets.
// Output: bridge/bin/wyrm-bridge-{linux-amd64,linux-arm64,windows-amd64.exe}
const root = path.resolve(import.meta.dirname, '..')
const bridgeDir = path.join(root, 'bridge')
const binDir = path.join(bridgeDir, 'bin')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version

const goBin = '/workspace/base/go/go/bin'
const env = {
  ...process.env,
  PATH: `${goBin}:${process.env.PATH ?? ''}`,
  GOPATH: process.env.GOPATH ?? '/workspace/base/go/gopath',
  CGO_ENABLED: '0',
}

const targets = [
  { goos: 'linux', goarch: 'amd64', out: 'wyrm-bridge-linux-amd64' },
  { goos: 'linux', goarch: 'arm64', out: 'wyrm-bridge-linux-arm64' },
  { goos: 'windows', goarch: 'amd64', out: 'wyrm-bridge-windows-amd64.exe' },
]

fs.mkdirSync(binDir, { recursive: true })
for (const { goos, goarch, out } of targets) {
  const dest = path.join(binDir, out)
  execFileSync(
    'go',
    ['build', '-trimpath', '-ldflags', `-s -w -X main.version=${version}`, '-o', dest, '.'],
    { cwd: bridgeDir, env: { ...env, GOOS: goos, GOARCH: goarch }, stdio: 'inherit' },
  )
  const size = fs.statSync(dest).size
  console.log(`${out}  ${(size / 1024 / 1024).toFixed(2)} MiB`)
}
console.log(`wyrm-bridge ${version}: ${targets.length} binaries in bridge/bin/`)