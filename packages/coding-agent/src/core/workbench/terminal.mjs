import { spawn } from 'node:child_process'
import { uid } from '@wyrm/agent-core/runtime'

const CAP = 200000
export class TerminalManager {
  constructor() {
    this.terminals = new Map()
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
    const terminal = { id, sessionId, cwd, child, buffer: '', closed: false, cols: 100, rows: 30 }
    this.terminals.set(id, terminal)
    child.stdout.on('data', (chunk) => {
      if (terminal.closed) return
      terminal.buffer = (terminal.buffer + chunk.toString('utf8')).slice(-CAP)
      onOutput?.(id, chunk.toString('utf8'))
    })
    child.stderr.on('data', (chunk) => {
      if (terminal.closed) return
      terminal.buffer = (terminal.buffer + chunk.toString('utf8')).slice(-CAP)
    })
    child.on('exit', () => {
      terminal.closed = true
      this.terminals.delete(id)
      onOutput?.(id, '\r\n[终端已退出]\r\n')
    })
    child.on('error', () => {
      terminal.closed = true
      this.terminals.delete(id)
    })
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
    terminal.cols = Math.min(Math.max(Number(cols) || 100, 20), 300)
    terminal.rows = Math.min(Math.max(Number(rows) || 30, 5), 200)
    terminal.child.stdin.write(`stty rows ${terminal.rows} cols ${terminal.cols}\n`)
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
  }
  closeSession(sessionId) {
    for (const terminal of [...this.terminals.values()]) {
      if (terminal.sessionId !== sessionId) continue
      terminal.closed = true
      try {
        process.kill(-terminal.child.pid, 'SIGKILL')
      } catch {}
      this.terminals.delete(terminal.id)
    }
  }
  closeAll() {
    for (const sessionId of new Set([...this.terminals.values()].map((t) => t.sessionId))) this.closeSession(sessionId)
  }
}