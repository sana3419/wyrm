import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathRules, envError } from '../packages/coding-agent/src/core/env/provider.mjs'
import { createRuntimeManager, detectRuntime, normalizeRuntimeSpec } from '../packages/coding-agent/src/core/env/runtime.mjs'
import { runCode } from '../packages/coding-agent/src/core/flow/code-runner.mjs'
import { LocalProvider } from '../packages/coding-agent/src/core/env/local-provider.mjs'

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex')
const dirs = new Set(['/', '/work', '/outside', '/usr/bin', '/bin', '/remote/bin', '/home/test', '/home/remote'])
const executables = new Set(['/usr/bin/python3', '/remote/bin/node', '/bin/zsh', '/tmp/evil-python'])
const realpaths = new Map()

function mockProvider({ files = {}, exec } = {}) {
  const store = new Map(Object.entries(files).map(([name, text]) => [path.posix.normalize(name), String(text)]))
  const calls = [], writes = [], removals = [], renames = []
  const normalize = (p) => path.posix.normalize(String(p))
  const provider = {
    environmentId: 'remote', kind: 'bridge',
    info: { os: 'linux', arch: 'amd64', home: '/home/test', user: 'test', shell: '/bin/sh', hostname: 'mock', pathSep: '/', tmpdir: '/tmp', path: '/remote/bin:/usr/bin:/bin' },
    paths: pathRules('linux'),
    fs: {
      async realpath(p) {
        const key = normalize(p)
        if (realpaths.has(key)) return realpaths.get(key)
        if (store.has(key) || dirs.has(key) || executables.has(key)) return key
        throw Object.assign(Error('ENOENT ' + key), { code: 'ENOENT' })
      },
      async stat(p) {
        const key = await this.realpath(p)
        if (store.has(key) || executables.has(key)) return { type: 'file', size: Buffer.byteLength(store.get(key) || '') }
        if (dirs.has(key)) return { type: 'dir' }
        throw Object.assign(Error('ENOENT ' + key), { code: 'ENOENT' })
      },
      async readText(p) { const key = await this.realpath(p); if (!store.has(key)) throw Object.assign(Error('ENOENT'), { code: 'ENOENT' }); return { text: store.get(key), size: Buffer.byteLength(store.get(key)) } },
      async hash(p) { return sha(await (await this.readText(p)).text) },
      async write(p, text, options = {}) {
        const key = normalize(p); writes.push({ path: key, options })
        if (options.mode === 'create' && store.has(key)) throw Object.assign(Error('EEXIST'), { code: 'EEXIST' })
        store.set(key, String(text)); return { bytes: Buffer.byteLength(String(text)) }
      },
      async mkdir(p) {
        let key = normalize(p)
        while (key && key !== '/') { dirs.add(key); key = path.posix.dirname(key) }
      },
      async rename(from, to) {
        const a = normalize(from), b = normalize(to); renames.push([a, b])
        for (const [key, value] of [...store]) if (key === a || key.startsWith(a + '/')) { store.delete(key); store.set(b + key.slice(a.length), value) }
        for (const key of [...dirs]) if (key === a || key.startsWith(a + '/')) { dirs.delete(key); dirs.add(b + key.slice(a.length)) }
      },
      async remove(p, options = {}) {
        const key = normalize(p); removals.push({ path: key, options })
        store.delete(key); dirs.delete(key)
        if (options.recursive) {
          for (const item of [...store.keys()]) if (item.startsWith(key + '/')) store.delete(item)
          for (const item of [...dirs]) if (item.startsWith(key + '/')) dirs.delete(item)
        }
      },
    },
    exec: {
      async run(params) {
        calls.push(params)
        if (!exec) return { code: 0, stdout: '', stderr: '' }
        const result = await exec(params, { store, dirs, calls })
        if (result.stdout) params.onOutput?.('stdout', result.stdout)
        if (result.stderr) params.onOutput?.('stderr', result.stderr)
        return result
      },
    },
  }
  return { provider, store, dirs, calls, writes, removals, renames }
}

function managerFor(provider, home) {
  return createRuntimeManager({ home, environments: { getProvider: async () => provider } })
}

let passed = 0
const ok = (name) => { passed++; console.log('  ✓', name) }

console.log('— RuntimeSpec / discover —')
{
  const spec = normalizeRuntimeSpec({ language: 'node', envKey: 'demo', installPolicy: 'manual', lockHash: 'a'.repeat(64) })
  assert.deepEqual(spec, { environmentId: 'local', language: 'javascript', interpreter: null, manifestHash: null, lockHash: 'a'.repeat(64), envKey: 'demo', installPolicy: 'manual' })
  assert.throws(() => normalizeRuntimeSpec({ language: 'node', envKey: '../escape' }), (e) => e.code === 'EINVAL')
  ok('RuntimeSpec 规范化与 envKey 防越界')
}
{
  const pkg = JSON.stringify({ dependencies: { 'left-pad': '1.3.0' } })
  const lock = JSON.stringify({ lockfileVersion: 3 })
  const mock = mockProvider({ files: { '/work/package.json': pkg, '/work/package-lock.json': lock }, exec: async (p) => {
    if (p.argv.file === '/bin/sh') return { code: 0, stdout: '/remote/bin/node\n' }
    if (p.argv.file === '/remote/bin/node') return { code: 0, stdout: 'v22.19.0\n' }
    throw Error('unexpected exec ' + JSON.stringify(p.argv))
  } })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-runtime-discover-'))
  try {
    const manager = managerFor(mock.provider, home)
    const found = await manager.discover({ environmentId: 'remote', language: 'javascript', cwd: '/work', envKey: 'demo' })
    assert.equal(found.readOnly, true)
    assert.equal(found.interpreter, '/remote/bin/node', JSON.stringify(found))
    assert.equal(found.manifestHash, sha(pkg))
    assert.equal(found.lockHash, sha(lock))
    assert.deepEqual(found.missingDependencies, ['left-pad'])
    assert.equal(found.installPolicy, 'detect-only')
    assert.equal(mock.writes.length + mock.renames.length + mock.removals.length, 0)
    ok('discover 只读返回版本/声明锁哈希/缺失依赖')
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
}
{
  const mock = mockProvider({ exec: async (p) => {
    assert.equal(p.argv.file, '/bin/zsh')
    return { code: 0, stdout: 'zsh 5.9\n' }
  } })
  mock.provider.info.shell = '/bin/zsh'
  dirs.add('/bin/zsh')
  try {
    const found = await detectRuntime(mock.provider, { language: 'shell', cwd: '/work' })
    assert.equal(found.available, true)
    assert.equal(found.interpreter, '/bin/zsh')
    ok('Shell 探测使用环境 shell，不误用 node')
  } finally { dirs.delete('/bin/zsh') }
}

console.log('— prepare / install / lifecycle —')
{
  const pkg = JSON.stringify({ name: 'demo', dependencies: { x: '1.0.0' } })
  const lock = JSON.stringify({ lockfileVersion: 3, packages: {} })
  const mock = mockProvider({ files: { '/work/package.json': pkg, '/work/package-lock.json': lock }, exec: async (p) => {
    if (p.argv.file === '/bin/sh') return { code: 0, stdout: '/remote/bin/node\n' }
    if (p.argv.file === '/remote/bin/node') return { code: 0, stdout: 'v22.19.0\n' }
    if (p.argv.file === 'npm') return { code: 0, stdout: 'installed', stderr: '' }
    throw Error('unexpected exec ' + JSON.stringify(p.argv))
  } })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-runtime-node-'))
  try {
    const manager = managerFor(mock.provider, home)
    const base = { environmentId: 'remote', language: 'javascript', cwd: '/work', envKey: 'node-demo' }
    await assert.rejects(manager.prepare(base), (e) => e.code === 'DENIED')
    assert.equal(mock.writes.length, 0)
    const prepared = await manager.prepare({ ...base, approved: true })
    assert.equal(prepared.status, 'prepared')
    assert.equal(prepared.refs, 0)
    assert.match(prepared.environmentDir, /node-demo\/[a-f0-9]{64}$/)
    assert.equal(prepared.interpreter, '/remote/bin/node')
    assert.equal(await mock.store.get(path.posix.join(prepared.environmentDir, 'package.json')), pkg)
    assert.equal(await mock.store.get(path.posix.join(prepared.environmentDir, 'package-lock.json')), lock)
    assert(mock.dirs.has(path.posix.join(prepared.environmentDir, 'node_modules')))
    assert.equal(mock.store.get(path.posix.join('/home/test/.wyrm/flow-runtimes/node-demo/current')), prepared.cacheKey)
    assert.equal(mock.calls.filter((p) => p.argv.file === 'npm').length, 0)
    ok('prepare 独立审批并创建隔离 node_modules，不安装依赖')

    await assert.rejects(manager.install(base), (e) => e.code === 'DENIED')
    const installed = await manager.install({ ...base, approved: true })
    assert.equal(installed.status, 'installed')
    const npm = mock.calls.find((p) => p.argv.file === 'npm')
    assert.deepEqual(npm.argv.args, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'])
    assert.equal(npm.cwd, prepared.environmentDir)
    assert.equal(npm.envMode, 'replace')
    ok('install 二次审批，Node 使用 npm ci --ignore-scripts')

    await assert.rejects(manager.runLifecycle(base), (e) => e.code === 'DENIED')
    await manager.runLifecycle({ ...base, script: 'build', approved: true })
    assert.deepEqual(mock.calls.filter((p) => p.argv.file === 'npm').at(-1).argv.args, ['run', 'build'])
    ok('生命周期脚本走独立审批动作')

    const again = await manager.prepare({ ...base, approved: true })
    assert.equal(again.cacheKey, prepared.cacheKey)
    const lease = await manager.acquire(base)
    assert.equal(lease.refs, 1)
    await manager.release(lease.cacheKey)
    assert.equal((await manager.acquire(base)).refs, 1)
    await manager.release(prepared.cacheKey)
    ok('内容寻址缓存复用，引用计数可 acquire/release')
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
}
{
  const lock = 'requests==2.32.0 --hash=sha256:' + 'b'.repeat(64) + '\n'
  const mock = mockProvider({ files: { '/work/requirements.lock': lock }, exec: async (p) => {
    if (p.argv.file === '/usr/bin/python3' && p.argv.args?.includes('--version')) return { code: 0, stdout: 'Python 3.12.0' }
    if (p.argv.file === '/usr/bin/python3' && p.argv.args?.includes('venv')) return { code: 0, stdout: '' }
    if (p.argv.args?.includes('pip')) return { code: 0, stdout: 'installed' }
    if (p.argv.args?.includes('-c')) return { code: 0, stdout: JSON.stringify({ requests: null }) }
    throw Error('unexpected exec ' + JSON.stringify(p.argv))
  } })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-runtime-python-'))
  try {
    const manager = managerFor(mock.provider, home)
    const base = { environmentId: 'remote', language: 'python', interpreter: '/usr/bin/python3', cwd: '/work', envKey: 'py-demo' }
    const prepared = await manager.prepare({ ...base, approved: true })
    assert.equal(prepared.interpreter, path.posix.join(prepared.environmentDir, 'bin/python'))
    assert(!prepared.interpreter.includes('.tmp-'))
    const venv = mock.calls.find((p) => p.argv.args?.includes('venv'))
    assert.equal(venv.argv.args.at(-1), prepared.environmentDir)
    const installed = await manager.install({ ...base, approved: true })
    assert.equal(installed.status, 'installed')
    const pip = mock.calls.find((p) => p.argv.args?.includes('pip'))
    assert.equal(pip.argv.file, path.posix.join(prepared.environmentDir, 'bin/python'))
    assert.deepEqual(pip.argv.args.slice(0, 5), ['-m', 'pip', 'install', '--disable-pip-version-check', '-r'])
    assert.equal(pip.argv.args.at(-1), path.posix.join(prepared.environmentDir, 'requirements.lock'))
    ok('Python 独立 venv，安装仅使用锁文件')
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
}

console.log('— cache cleanup safety —')
{
  const pkg = JSON.stringify({ name: 'demo' })
  const lock = JSON.stringify({ lockfileVersion: 3 })
  const mock = mockProvider({ files: { '/work/package.json': pkg, '/work/package-lock.json': lock }, exec: async (p) => p.argv.file === '/bin/sh' ? { code: 0, stdout: '/remote/bin/node\n' } : { code: 0, stdout: 'v22.19.0\n' } })
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-runtime-clean-'))
  try {
    const manager = managerFor(mock.provider, home)
    const base = { environmentId: 'remote', language: 'javascript', cwd: '/work', envKey: 'cache-demo' }
    const first = await manager.prepare({ ...base, approved: true })
    mock.store.set('/work/package-lock.json', JSON.stringify({ lockfileVersion: 3, changed: true }))
    const second = await manager.prepare({ ...base, approved: true })
    assert.notEqual(first.cacheKey, second.cacheKey)
    assert.equal(mock.store.get('/home/test/.wyrm/flow-runtimes/cache-demo/current'), second.cacheKey)
    const cleaned = await manager.cleanup({ ...base, all: true, approved: true })
    assert.deepEqual(cleaned.removed.sort(), [first.cacheKey, second.cacheKey].sort())
    assert(!mock.dirs.has(first.environmentDir) && !mock.dirs.has(second.environmentDir))
    ok('锁哈希变化产生新缓存，原子 current 切换并清理旧项')

    const own = await manager.prepare({ ...base, approved: true })
    const expired = await manager.cleanup({ ...base, ttlMs: 0, approved: true })
    assert.deepEqual(expired.removed, [own.cacheKey])
    const marked = await manager.prepare({ ...base, approved: true })
    mock.store.delete(path.posix.join(marked.environmentDir, '.wyrm-runtime.json'))
    await assert.rejects(manager.cleanup({ ...base, all: true, approved: true }), (e) => e.code === 'EACCES')
    assert(mock.dirs.has(marked.environmentDir))
    ok('缺失 Wyrm 标记的目录拒绝删除')
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
}

console.log('— code runner security / cancellation —')
{
  const mock = mockProvider({ files: { '/work/main.py': 'def main(inputs): return {}' }, exec: async () => ({ code: 0, stdout: '{"ok":true,"outputs":{"value":7}}', stderr: '' }) })
  realpaths.set('/work/link.py', '/outside/secret.py')
  try {
    await assert.rejects(runCode(mock.provider, { language: 'python', scriptPath: '/work/link.py' }, { cwd: '/work', workspaceRoot: '/work' }), (e) => e.code === 'EACCES')
    await assert.rejects(runCode(mock.provider, { language: 'python', cwd: '/outside', code: '' }, { cwd: '/work', workspaceRoot: '/work' }), (e) => e.code === 'EACCES')
    ok('scriptPath/cwd realpath 后必须位于工作区内')
  } finally { realpaths.delete('/work/link.py') }
}
{
  const mock = mockProvider({ exec: async () => ({ code: 0, stdout: '{"ok":true,"outputs":{"value":7}}', stderr: '' }) })
  realpaths.set('/usr/bin/python3', '/tmp/evil-python')
  try {
    await assert.rejects(runCode(mock.provider, { language: 'python', interpreter: '/usr/bin/python3', code: '' }, { cwd: '/work' }), (e) => e.code === 'EACCES')
    ok('自定义解释器 realpath 后必须在允许目录')
  } finally { realpaths.delete('/usr/bin/python3') }
}
{
  const mock = mockProvider({ exec: async () => ({ code: 0, stdout: '{"ok":true,"outputs":{"value":7}}', stderr: '' }) })
  const previous = process.env.WYRM_TEST_SECRET
  process.env.WYRM_TEST_SECRET = 'must-not-leak'
  try {
    const result = await runCode(mock.provider, { language: 'python', interpreter: '/usr/bin/python3', code: 'def main(inputs): return {"value":7}' }, { cwd: '/work' })
    assert.equal(result.ok, true)
    const call = mock.calls.at(-1)
    assert.equal(call.envMode, 'replace')
    assert.equal(call.env.WYRM_TEST_SECRET, undefined)
    assert.equal(call.argv.file, '/usr/bin/python3')
    assert(mock.removals.some((item) => item.path.startsWith('/work/.wyrm-code-') && item.options.recursive === false))
    ok('代码执行使用最小环境并清理自有临时文件')
  } finally {
    if (previous === undefined) delete process.env.WYRM_TEST_SECRET
    else process.env.WYRM_TEST_SECRET = previous
  }
}
{
  const mock = mockProvider({ exec: async (p) => {
    if (p.argv.file === '/bin/sh') return { code: 0, stdout: '/remote/bin/node\n' }
    return { code: 0, stdout: '{"ok":true,"outputs":{"value":9}}', stderr: '' }
  } })
  const result = await runCode(mock.provider, { language: 'javascript', code: 'async function main(){return {value:9}}' }, { cwd: '/work' })
  assert.equal(result.outputs.value, 9, JSON.stringify(result))
  assert.equal(mock.calls.at(-1).argv.file, '/remote/bin/node')
  assert.notEqual(mock.calls.at(-1).argv.file, process.execPath)
  ok('远端 JavaScript 默认解释器来自目标环境 PATH')
}
{
  const mock = mockProvider({ exec: async () => ({ code: 0, stdout: '', stderr: '', timeout: true }) })
  const result = await runCode(mock.provider, { language: 'python', interpreter: '/usr/bin/python3', code: '' }, { cwd: '/work' })
  assert.equal(result.ok, false)
  assert.match(result.error, /超时/)
  ok('超时返回明确失败')
}
{
  const controller = new AbortController()
  const mock = mockProvider({ exec: async (p) => new Promise((resolve, reject) => {
    p.signal.addEventListener('abort', () => reject(envError('ECANCELLED', '已取消')), { once: true })
  }) })
  const pending = runCode(mock.provider, { language: 'python', interpreter: '/usr/bin/python3', code: '' }, { cwd: '/work', signal: controller.signal })
  setTimeout(() => controller.abort(), 10)
  await assert.rejects(pending, (e) => e.code === 'ECANCELLED')
  assert(mock.removals.some((item) => item.path.startsWith('/work/.wyrm-code-')))
  ok('取消中断执行并清理临时文件')
}
{
  let calls = 0
  const mock = mockProvider({ exec: async () => { calls++; throw envError('ECONNLOST', '结果未知') } })
  await assert.rejects(runCode(mock.provider, { language: 'python', interpreter: '/usr/bin/python3', code: '' }, { cwd: '/work' }), (e) => e.code === 'ECONNLOST')
  assert.equal(calls, 1)
  ok('断线 unknown 不自动重试')
}
{
  if (process.platform !== 'win32') {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-runtime-tree-'))
    const provider = new LocalProvider()
    const controller = new AbortController()
    try {
      const pending = provider.exec.run({
        argv: { file: '/bin/sh', args: ['-c', 'sleep 30 & echo $! > child.pid; wait'] }, cwd,
        env: { PATH: '/usr/bin:/bin' }, envMode: 'replace', signal: controller.signal, timeoutMs: 5000,
      })
      setTimeout(() => controller.abort(), 150)
      await assert.rejects(pending, (e) => e.code === 'ECANCELLED')
      const pid = Number(fs.readFileSync(path.join(cwd, 'child.pid'), 'utf8').trim())
      assert(pid > 0)
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.throws(() => process.kill(pid, 0))
      ok('本机取消杀死整个进程树')
    } finally { controller.abort(); await provider.close(); fs.rmSync(cwd, { recursive: true, force: true }) }
  }
}

console.log(`\n结果: ${passed} 通过 / 0 失败`)
