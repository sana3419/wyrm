// TerminalManager：会话终端的缓冲/归属/生命周期管理。
// PTY 创建/输入/尺寸/目录/关闭全部委托会话所属环境的 Provider.pty（本机 script 机制 / 远端 Bridge PTY）。
// 终端属于具体运行环境：切换会话或环境绝不会把输入发到另一台机器。
import { uid } from '@wyrm/agent-core/runtime'

const CAP = 200000

export class TerminalManager {
  constructor(onState) {
    this.terminals = new Map()
    this.onState = onState
  }
  open(sessionId, cwd, onOutput, provider) {
    if (!provider) throw Error('终端需要运行环境')
    const id = uid()
    const terminal = {
      id, sessionId, cwd, provider, buffer: '', closed: false, cols: 100, rows: 30, sequence: 0,
      environmentId: provider.environmentId,
    }
    const push = (text) => {
      if (terminal.closed || !text) return
      terminal.buffer = (terminal.buffer + text).slice(-CAP)
      onOutput?.(id, text, terminal.sequence = (terminal.sequence || 0) + 1)
    }
    const finish = (note) => {
      if (terminal.closed) return
      terminal.closed = true
      this.terminals.delete(id)
      if (note) {
        terminal.buffer = (terminal.buffer + note).slice(-CAP)
        onOutput?.(id, note, terminal.sequence = (terminal.sequence || 0) + 1)
      }
      this.onState?.(sessionId)
    }
    let handle
    try {
      handle = provider.pty.open({
        cwd, cols: terminal.cols, rows: terminal.rows, owner: sessionId,
        onData: push,
        onExit: ({ code, lost } = {}) => finish(lost ? '\r\n[连接已断开，远端终端状态未知]\r\n' : '\r\n[终端已退出]\r\n'),
      })
    } catch (e) {
      finish('\r\n[终端启动失败：' + (e.message || e) + ']\r\n')
      return { terminalId: id, cwd, cols: terminal.cols, rows: terminal.rows, failed: true }
    }
    terminal.handle = handle
    this.terminals.set(id, terminal)
    return { terminalId: id, cwd, cols: terminal.cols, rows: terminal.rows, environmentId: provider.environmentId }
  }
  get(id, sessionId) {
    const terminal = this.terminals.get(id)
    if (!terminal || terminal.sessionId !== sessionId) throw Error('终端不存在或不属于当前会话')
    return terminal
  }
  // 目录占用检查（worktree 清理保护）：本机走 /proc 后代遍历，远端查 shell 当前目录。
  async usesDirectory(under) {
    for (const terminal of this.terminals.values()) {
      if (under(terminal.cwd)) return true
      const handle = terminal.handle
      if (!handle || terminal.closed) continue
      if (typeof handle.usesDirectory === 'function') {
        if (handle.usesDirectory(under)) return true
        continue
      }
      try {
        const live = await handle.cwd()
        if (live && under(live)) return true
      } catch { return true }
    }
    return false
  }
  async currentDirectory(id, sessionId) {
    const terminal = this.get(id, sessionId)
    try { return (await terminal.handle?.cwd()) || null } catch { return null }
  }
  input(id, sessionId, data) {
    const terminal = this.get(id, sessionId)
    if (terminal.closed) throw Error('终端已关闭')
    terminal.handle.input(String(data))
  }
  resize(id, sessionId, cols, rows) {
    const terminal = this.get(id, sessionId)
    const width = Math.trunc(Math.min(Math.max(Number(cols) || 100, 20), 300))
    const height = Math.trunc(Math.min(Math.max(Number(rows) || 30, 5), 200))
    if (terminal.applied && terminal.cols === width && terminal.rows === height) return
    terminal.cols = width
    terminal.rows = height
    terminal.applied = false
    try { terminal.handle.resize(width, height); terminal.applied = true } catch {}
  }
  read(id, sessionId, lines = 100) {
    const terminal = this.get(id, sessionId)
    return terminal.buffer.split('\n').slice(-Math.min(Math.max(Number(lines) || 100, 1), 1000)).join('\n')
  }
  close(id, sessionId) {
    const terminal = this.get(id, sessionId)
    terminal.closed = true
    try { terminal.handle.close() } catch {}
    this.terminals.delete(id)
    this.onState?.(sessionId)
  }
  closeSession(sessionId) {
    let any = false
    for (const terminal of [...this.terminals.values()]) {
      if (terminal.sessionId !== sessionId) continue
      terminal.closed = true
      any = true
      try { terminal.handle.close() } catch {}
      this.terminals.delete(terminal.id)
    }
    if (any) this.onState?.(sessionId)
  }
  closeAll() {
    for (const sessionId of new Set([...this.terminals.values()].map((t) => t.sessionId))) this.closeSession(sessionId)
  }
}