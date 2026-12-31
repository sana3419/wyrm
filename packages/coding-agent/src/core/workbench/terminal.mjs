import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { uid } from '@wyrm/agent-core/runtime'

const CAP = 200000
export class TerminalManager {
  constructor(onState) {
    this.terminals = new Map()
    // Lifecycle changes (natural exit, error, close) must reach the frontend,
    // not just disappear from the Map while a stale tab stays on screen.
    this.onState = onState
  }
  open(sessionId, cwd, onOutput) {
    const id = uid()
    const shell = process.env.SHELL || '/bin/bash'
    const child = spawn('script', ['-qefc', shell, '/dev/null'], {
      cwd,
      env: { ...process.env, TERM: 'xterm-256color' },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    })
    const terminal = { id, sessionId, cwd, child, buffer: '', closed: false, cols: 100, rows: 30,
      // Multibyte UTF-8 characters can split across chunks; decode incrementally.
      outDecoder: new StringDecoder('utf8'), errDecoder: new StringDecoder('utf8'),
      lastOutput: 0, pending: null, idleTimer: null }
    this.terminals.set(id, terminal)
    child.stdout.on('data', (chunk) => {
      if (terminal.closed) return
      terminal.lastOutput = Date.now()
      const text = terminal.outDecoder.write(chunk)
      if (!text) return
      terminal.buffer = (terminal.buffer + text).slice(-CAP)
      onOutput?.(id, text)
      if (terminal.pending) this._scheduleResize(terminal)
    })
    child.stderr.on('data', (chunk) => {
      if (terminal.closed) return
      terminal.lastOutput = Date.now()
      const text = terminal.errDecoder.write(chunk)
      if (text) terminal.buffer = (terminal.buffer + text).slice(-CAP)
    })
    const finish = (note) => {
      if (terminal.closed) return
      terminal.closed = true
      if (terminal.idleTimer) clearTimeout(terminal.idleTimer)
      const tail = terminal.outDecoder.end() + terminal.errDecoder.end()
      if (tail) terminal.buffer = (terminal.buffer + tail).slice(-CAP)
      this.terminals.delete(id)
      if (note) onOutput?.(id, note)
      this.onState?.(sessionId)
    }
    child.on('exit', () => finish('\r\n[终端已退出]\r\n'))
    child.on('error', () => finish('\r\n[终端启动失败]\r\n'))
    child.stdin.on('error', () => {})
    return { terminalId: id, cwd, cols: terminal.cols, rows: terminal.rows }
  }
  get(id, sessionId) {
    const terminal = this.terminals.get(id)
    if (!terminal || terminal.sessionId !== sessionId) throw Error('终端不存在或不属于当前会话')
    return terminal
  }
  input(id, sessionId, data) {
    const terminal = this.get(id, sessionId)
    if (terminal.closed) throw Error('终端已关闭')
    terminal.child.stdin.write(String(data))
  }
  resize(id, sessionId, cols, rows) {
    const terminal = this.get(id, sessionId)
    const nextCols = Math.min(Math.max(Number(cols) || 100, 20), 300)
    const nextRows = Math.min(Math.max(Number(rows) || 30, 5), 200)
    if (nextCols === terminal.cols && nextRows === terminal.rows && !terminal.pending) return
    // Defer the stty injection until output settles: writing it into stdin while
    // a program is actively producing output corrupts that program's input.
    terminal.pending = { cols: nextCols, rows: nextRows }
    this._scheduleResize(terminal)
  }
  _scheduleResize(terminal) {
    if (terminal.idleTimer) clearTimeout(terminal.idleTimer)
    const quiet = Date.now() - terminal.lastOutput
    const wait = Math.max(20, 180 - quiet)
    terminal.idleTimer = setTimeout(() => {
      terminal.idleTimer = null
      if (terminal.closed || !terminal.pending) return
      // Still producing output? Keep waiting rather than inject mid-stream.
      if (Date.now() - terminal.lastOutput < 160) return this._scheduleResize(terminal)
      const { cols, rows } = terminal.pending
      terminal.pending = null
      terminal.cols = cols
      terminal.rows = rows
      try { terminal.child.stdin.write(`stty rows ${rows} cols ${cols}\n`) } catch {}
    }, wait).unref()
  }
  read(id, sessionId, lines = 100) {
    const terminal = this.get(id, sessionId)
    return terminal.buffer.split('\n').slice(-Math.min(Math.max(Number(lines) || 100, 1), 1000)).join('\n')
  }
  close(id, sessionId) {
    const terminal = this.get(id, sessionId)
    terminal.closed = true
    terminal.child.stdin.write('exit\n')
    setTimeout(() => {
      try {
        process.kill(-terminal.child.pid, 'SIGKILL')
      } catch {}
    }, 300).unref()
    this.terminals.delete(id)
    this.onState?.(sessionId)
  }
  closeSession(sessionId) {
    let any = false
    for (const terminal of [...this.terminals.values()]) {
      if (terminal.sessionId !== sessionId) continue
      terminal.closed = true
      any = true
      try {
        process.kill(-terminal.child.pid, 'SIGKILL')
      } catch {}
      this.terminals.delete(terminal.id)
    }
    if (any) this.onState?.(sessionId)
  }
  closeAll() {
    for (const sessionId of new Set([...this.terminals.values()].map((t) => t.sessionId))) this.closeSession(sessionId)
  }
}