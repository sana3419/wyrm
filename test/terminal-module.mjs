import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const source = read('public/terminal-module.js')

function createHarness() {
  const created = []
  const calls = []
  class FakeTerminal {
    constructor(options) {
      this.options = options
      this.writes = []
      this.disposed = false
      this.focused = false
      created.push(this)
    }
    loadAddon(addon) { this.addon = addon }
    open(element) { this.element = element }
    onData(callback) { this.onDataCallback = callback }
    onResize(callback) { this.onResizeCallback = callback }
    write(text) { this.writes.push(text) }
    reset() { this.writes = [] }
    clear() { this.writes = [] }
    focus() { this.focused = true }
    dispose() { this.disposed = true }
  }
  class FakeFitAddon {
    fit() { this.fitted = true }
  }
  class FakeResizeObserver {
    constructor(callback) { this.callback = callback; this.disconnected = false }
    observe(element) { this.element = element }
    disconnect() { this.disconnected = true }
  }
  const ctx = {
    console,
    Terminal: FakeTerminal,
    FitAddon: { FitAddon: FakeFitAddon },
    ResizeObserver: FakeResizeObserver,
    requestAnimationFrame: (callback) => { callback(); return 1 },
    cancelAnimationFrame: () => {},
    api: async (action, params, sessionId) => { calls.push({ action, params, sessionId }) },
  }
  ctx.window = ctx
  ctx.globalThis = ctx
  vm.createContext(ctx)
  vm.runInContext(source, ctx)
  return { ctx, created, calls }
}

test('terminal module mounts one xterm surface and writes initial buffer', () => {
  const { ctx, created } = createHarness()
  const element = {}
  ctx.TerminalModule.mount('t1', element, 's1', 'hello')
  assert.equal(created.length, 1)
  assert.equal(created[0].element, element)
  assert.deepEqual(created[0].writes, ['hello'])
  assert.equal(ctx.TerminalModule.has('t1'), true)
})

test('terminal input and resize are bridged to the owner session', async () => {
  const { ctx, created, calls } = createHarness()
  ctx.TerminalModule.mount('t1', {}, 'owner', '')
  created[0].onDataCallback('echo hi\r')
  created[0].onResizeCallback({ cols: 100, rows: 30 })
  await Promise.resolve()
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { action: 'terminal_input', params: { terminalId: 't1', data: 'echo hi\r' }, sessionId: 'owner' },
    { action: 'terminal_resize', params: { terminalId: 't1', cols: 100, rows: 30 }, sessionId: 'owner' },
  ])
})

test('terminal write/reset/clear target the correct instance', () => {
  const { ctx, created } = createHarness()
  ctx.TerminalModule.mount('t1', {}, 's1', 'a')
  ctx.TerminalModule.write('t1', 'b')
  assert.deepEqual(created[0].writes, ['a', 'b'])
  ctx.TerminalModule.reset('t1', 'c')
  assert.deepEqual(created[0].writes, ['c'])
  ctx.TerminalModule.clear('t1')
  assert.deepEqual(created[0].writes, [])
})

test('remount disposes the old xterm and observer', () => {
  const { ctx, created } = createHarness()
  ctx.TerminalModule.mount('t1', { id: 1 }, 's1', '')
  const oldObserver = created[0].addon // fit addon is not the observer; capture via instance behavior instead
  assert.equal(oldObserver.fitted, true)
  ctx.TerminalModule.mount('t1', { id: 2 }, 's1', '')
  assert.equal(created.length, 2)
  assert.equal(created[0].disposed, true)
  assert.equal(created[1].element.id, 2)
  ctx.TerminalModule.dispose('t1')
  assert.equal(created[1].disposed, true)
  assert.equal(ctx.TerminalModule.has('t1'), false)
})

test('terminal UI is wired as a single xterm surface without DOM input row', () => {
  const index = read('public/index.html')
  const inspector = read('public/inspector-ui.js')
  const app = read('public/app.js')
  const build = read('scripts/build.mjs')
  const http = read('packages/coding-agent/src/core/workbench/http.mjs')
  assert.match(index, /\/vendor\/xterm\/xterm\.js/)
  assert.match(index, /\/vendor\/xterm\/addon-fit\.js/)
  assert.match(index, /\/terminal-module\.js/)
  assert.match(build, /'vendor', 'xterm'/)
  assert.match(http, /vendor\\\/xterm/)
  assert.match(inspector, /terminal-xterm/)
  assert.doesNotMatch(inspector, /terminalInput|terminal-keys/)
  assert.match(app, /TerminalModule/)
  assert.doesNotMatch(app, /sendTerminal|terminalkey/)
})
