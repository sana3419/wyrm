import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

// Exercise the actual stdio protocol. Supply a separately built binary when
// comparing versions; the normal workbench suite uses build:bridge output.
const platform = process.platform
const arch = process.arch === 'x64' ? 'amd64' : process.arch
const name = `wyrm-bridge-${platform === 'win32' ? 'windows' : platform}-${arch}${platform === 'win32' ? '.exe' : ''}`
const binDir = process.env.WYRM_BRIDGE_DIR || path.resolve(import.meta.dirname, '../bridge/bin')
const binary = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(binDir, name)
const home = mkdtempSync(path.join(tmpdir(), 'wyrm-output-'))
const child = spawn(binary, ['--stdio'], {
  cwd: home, env: { ...process.env, HOME: home, WYRM_HOME: home }, stdio: ['pipe', 'pipe', 'inherit'],
})
const exited = once(child, 'exit')
const timeout = setTimeout(() => child.kill(), 15000)
const lines = createInterface({ input: child.stdout })
const payload = `
  const fs = require('node:fs')
  for (const fd of [1, 2]) {
    const data = Buffer.from((fd + ':0123456789abcdef').repeat(32769))
    for (let offset = 0; offset < data.length;) offset += fs.writeSync(fd, data, offset)
  }
`
const expected = { stdout: Buffer.from('1:0123456789abcdef'.repeat(32769)), stderr: Buffer.from('2:0123456789abcdef'.repeat(32769)) }
// Use an immediately exiting native producer on Linux: Node teardown alone
// can give a broken pump enough time to finish before Wait closes its pipes.
const producer = { file: process.execPath, args: ['-e', payload] }
if (platform === 'linux') {
  for (const [stream, bytes] of Object.entries(expected)) writeFileSync(path.join(home, stream), bytes)
  producer.file = '/bin/sh'
  producer.args = ['-c', 'cat stdout && exec cat stderr >&2']
}
const failed = []
let count = 0
let chunks
function run() {
  chunks = { stdout: [], stderr: [] }
  child.stdin.write(JSON.stringify({ id: count, method: 'exec.run', params: {
    ch: `output-${count}`, argv: producer,
  } }) + '\n')
}
try {
  await once(child, 'spawn')
  run()
  for await (const line of lines) {
    const frame = JSON.parse(line)
    if (!frame.ev) { assert.equal(frame.ok, true, frame.error?.message); continue }
    assert.equal(frame.ch, `output-${count}`, 'output after exit or incorrect channel')
    if (frame.ev === 'exec.out') {
      chunks[frame.data.stream].push(Buffer.from(frame.data.data, 'base64'))
      // Occasionally apply backpressure while the producer is exiting.
      if (count % 2 === 0) await delay(1)
      continue
    }
    assert.equal(frame.ev, 'exec.exit')
    assert.equal(frame.data.code, 0)
    for (const stream of ['stdout', 'stderr']) {
      const actual = Buffer.concat(chunks[stream])
      if (!actual.equals(expected[stream])) failed.push({ count, stream, bytes: actual.length, expected: expected[stream].length })
    }
    if (++count === 24) child.stdin.end()
    else run()
  }
  assert.equal((await exited)[0], 0)
  assert.equal(count, 24)
  assert.deepEqual(failed, [])
  console.log(`${count} commands: ${expected.stdout.length} bytes per stream, exact content before exit`)
} finally {
  clearTimeout(timeout)
  if (child.exitCode === null && !child.signalCode) child.kill()
  await exited.catch(() => {})
  rmSync(home, { recursive: true, force: true })
}
