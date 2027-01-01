import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { uid } from '@wyrm/agent-core/runtime'

const CAP = 200000
// script(1) owns the PTY master. Resolve its shell without sending anything
// through the interactive channel. /proc may be unavailable on other hosts.
function shellProc(terminal) {
  if (process.platform !== 'linux' || terminal.closed || !terminal.child.pid) return
  const pid = terminal.child.pid
  try {
    const shell = fs.readFileSync('/proc/' + pid + '/task/' + pid + '/children', 'utf8').trim().split(/\s+/)[0]
    if (!shell) return
    const proc = '/proc/' + shell
    const tty = fs.readlinkSync(proc + '/fd/0')
    if (/^\/dev\/pts\/\d+$/.test(tty)) return proc
  } catch {}
}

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
    const child = spawn('script', ['-qefc', 'exec "$SHELL"', '/dev/null'], {
      cwd,
      env: { ...process.env, SHELL: shell, TERM: 'xterm-256color' },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    })
    const terminal = { id, sessionId, cwd, child, buffer: '', closed: false, cols: 100, rows: 30,
      // Multibyte UTF-8 characters can split across chunks; decode incrementally.
      outDecoder: new StringDecoder('utf8'), errDecoder: new StringDecoder('utf8') }
    this.terminals.set(id, terminal)
    child.stdout.on('data', (chunk) => {
      if (terminal.closed) return
      const text = terminal.outDecoder.write(chunk)
      if (!text) return
      terminal.buffer = (terminal.buffer + text).slice(-CAP)
      onOutput?.(id, text, terminal.sequence = (terminal.sequence || 0) + 1)
    })
    child.stderr.on('data', (chunk) => {
      if (terminal.closed) return
      const text = terminal.errDecoder.write(chunk)
      if (text) {
        terminal.buffer = (terminal.buffer + text).slice(-CAP)
        onOutput?.(id, text, terminal.sequence = (terminal.sequence || 0) + 1)
      }
    })
    const finish = (note) => {
      if (terminal.closed) return
      terminal.closed = true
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
  usesDirectory(under) {
    for (const terminal of this.terminals.values()) {
      if (under(terminal.cwd)) return true
      // On Linux the script wrapper's cwd stays fixed when its shell runs cd.
      // Check the live shell and its descendants before removing a worktree.
      if (process.platform !== 'linux' || !terminal.child.pid) continue
      const pending = [terminal.child.pid], seen = new Set()
      while (pending.length) {
        const pid = pending.pop()
        if (seen.has(pid)) continue
        seen.add(pid)
        if (seen.size > 1024) return true
        try {
          if (under(fs.readlinkSync('/proc/' + pid + '/cwd'))) return true
          const children = fs.readFileSync('/proc/' + pid + '/task/' + pid + '/children', 'utf8')
          for (const child of children.trim().split(/\s+/)) if (child) pending.push(Number(child))
        } catch (error) {
          if (!['ENOENT', 'ESRCH'].includes(error.code)) return true
        }
      }
    }
    return false
  }
  currentDirectory(id, sessionId) {
    const proc = shellProc(this.get(id, sessionId))
    try { return proc ? fs.readlinkSync(proc + '/cwd') : null }
    catch { return null }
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
    const width = Math.trunc(nextCols), height = Math.trunc(nextRows)
    if (terminal.applied && terminal.cols === width && terminal.rows === height) return
    terminal.cols = width
    terminal.rows = height
    terminal.applied = false
    const proc = shellProc(terminal)
    if (!proc) return
    let fd
    try {
      // Give stty a dedicated descriptor to the slave. It uses ioctl, and
      // cannot type a command or a newline into the foreground program.
      fd = fs.openSync(proc + '/fd/0', fs.constants.O_RDONLY | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK)
      execFileSync('/usr/bin/stty', ['cols', String(width), 'rows', String(height)], {
        stdio: [fd, 'ignore', 'ignore'], timeout: 500,
      })
      terminal.applied = true
    } catch {
      // A closed shell or an unsupported PTY keeps its existing dimensions.
    } finally { if (fd !== undefined) fs.closeSync(fd) }
  }
  read(id, sessionId, lines = 100) {
    const terminal = this.get(id, sessionId)
    return terminal.buffer.split('\n').slice(-Math.min(Math.max(Number(lines) || 100, 1), 1000)).join('\n')
  }
  close(id, sessionId) {
    const terminal = this.get(id, sessionId)
    terminal.closed = true
    terminal.child.stdin.end()
    try { process.kill(-terminal.child.pid, 'SIGHUP') } catch {}
    setTimeout(() => {
      try {
        if (terminal.child.exitCode === null && terminal.child.signalCode === null)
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
