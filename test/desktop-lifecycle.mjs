import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import vm from 'node:vm'

// Run the actual main entry, but replace Electron, the sidecar and the clock.
const source = readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8')
async function launch() {
  const calls = []
  const errors = []
  const timers = new Set()
  let now = 0
  const child = Object.assign(new EventEmitter(), {
    pid: 1, stdout: new EventEmitter(), stderr: new EventEmitter(),
    kill() { calls.push('kill'); this.killed = true },
  })
  const app = Object.assign(new EventEmitter(), {
    getPath: () => '.', getAppPath: () => '.', setPath() {}, getVersion: () => 'test',
    requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(),
    quit() { calls.push('quit'); this.emit('before-quit') },
  })
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} })
    isDestroyed() { return false }
    loadURL(url) { calls.push(url.startsWith('data:') ? 'splash' : url) }
  }
  class Tray extends EventEmitter { setToolTip() {} setContextMenu() {} destroy() {} }
  const modules = {
    electron: { app, BrowserWindow, Tray, Menu: { buildFromTemplate() {} }, ipcMain: { handle() {} },
      nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
      dialog: { showErrorBox: (title, message) => errors.push({ title, message }) } },
    'electron-updater': { autoUpdater: new EventEmitter() },
    'node:path': path,
    'node:fs': { mkdirSync() {}, appendFileSync() {}, readFileSync: () => '{}' },
    'node:net': { createServer: () => Object.assign(new EventEmitter(), {
      listen(port, host, cb) { cb() }, address: () => ({ port: 4667 }), close(cb) { cb() },
    }) },
    'node:child_process': { spawn() { calls.push('spawn'); return child } },
  }
  vm.runInNewContext(source, {
    require(name) { assert.ok(Object.hasOwn(modules, name), name); return modules[name] },
    __dirname: '.', process: { env: {}, platform: 'linux', execPath: 'node' }, console, URL,
    Date: class extends Date { static now() { return now } },
    setTimeout(fn, ms) { const timer = { fn, at: now + ms }; timers.add(timer); return timer },
    clearTimeout(timer) { timers.delete(timer) },
  })
  await tick()
  assert.deepEqual(calls, ['splash', 'spawn'])
  return { app, child, calls, errors, advance(ms) {
    now += ms
    for (const timer of timers) if (timer.at <= now) { timers.delete(timer); timer.fn() }
  } }
}
for (const elapsed of [5000, 35000, 59999]) {
  const { child, calls, errors, advance } = await launch()
  advance(elapsed)
  child.emit('exit', 7, null)
  await tick()
  advance(60000)
  assert.equal(errors.length, 1, `exit before ready at ${elapsed}ms`)
  assert.match(errors[0].message, /7/)
  assert.equal(calls.filter(c => c === 'quit').length, 1)
}
{
  const { child, errors, calls, advance } = await launch()
  advance(60000)
  await tick()
  child.emit('exit', null, 'SIGTERM')
  await tick()
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /超时/)
  assert.ok(calls.includes('kill'))
}
{
  const { child, errors } = await launch()
  child.emit('error', new Error('spawn failed'))
  await tick()
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /spawn failed/)
}
{
  const { app, child, errors, calls } = await launch()
  app.quit()
  child.emit('exit', null, 'SIGTERM')
  await tick()
  assert.deepEqual(calls, ['splash', 'spawn', 'quit', 'kill'])
  assert.deepEqual(errors, [])
}
for (const normal of [true, false]) {
  const { app, child, errors, calls, advance } = await launch()
  child.stdout.emit('data', 'Wyrm  http://127.0.0.1:4668\nWyrm  http://127.0.0.1:46')
  await tick()
  assert.deepEqual(calls, ['splash', 'spawn'])
  child.stdout.emit('data', '67\n')
  await tick()
  assert.equal(calls[2], 'http://127.0.0.1:4667')
  advance(70000)
  if (normal) app.quit()
  child.emit('exit', null, 'SIGTERM')
  await tick()
  assert.equal(errors.length, normal ? 0 : 1)
  if (!normal) assert.match(errors[0].message, /SIGTERM/)
  assert.equal(calls.filter(c => c === 'quit').length, 1)
  assert.equal(calls.includes('kill'), normal, 'never kill an already exited sidecar')
}
console.log('Desktop splash, startup exit, timeout, spawn failure, runtime exit and normal quit passed')
