import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Isolate discovery and stub only port preflight. Never invoke the real suites.
const dir = mkdtempSync(path.join(tmpdir(), 'wyrm-selection-'))
try {
  copyFileSync(new URL('./run.mjs', import.meta.url), path.join(dir, 'run.mjs'))
  writeFileSync(path.join(dir, 'ports.cjs'), `require('node:net').createServer = () => ({
    once() {}, listen(port, host, cb) { cb() }, close(cb) { cb() },
  })`)
  const run = (...args) => spawnSync(process.execPath, ['--require', './ports.cjs', 'run.mjs', ...args], {
    cwd: dir, encoding: 'utf8', timeout: 10000,
  })
  assert.equal(run().status, 1, 'empty discovery must fail')
  writeFileSync(path.join(dir, 'alpha.mjs'), `console.log('ran-alpha')`)
  writeFileSync(path.join(dir, 'beta.mjs'), 'process.exit(2)')
  for (const args of [['typo'], ['alpha', 'typo'], ['']]) {
    const r = run(...args)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /未匹配/)
    assert.doesNotMatch(r.stdout, /ran-alpha/)
  }
  const pass = run('alpha', 'alph')
  assert.equal(pass.status, 0)
  assert.equal(pass.stdout.match(/ran-alpha/g)?.length, 1)
  assert.match(pass.stdout, /1\/1 suites passed/)
  assert.equal(run('beta').status, 1)
  assert.equal(run().status, 1)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log('Suite discovery, unmatched selectors, deduplication and failure propagation passed')
