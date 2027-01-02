// JupyterLab-style terminal module: one xterm surface per terminal tab.
// Input and output share the same xterm buffer; the shell/PTY owns prompt,
// history, completion and control keys. No DOM input row is used.
(function () {
  const instances = new Map()
  // 终端最近输出的尾部缓存：xterm 实例销毁后仍保留最后一屏，供检查器在终端退出/断线时展示。
  const retained = new Map()
  const TAIL_CAP = 64000
  const remember = (terminalId, text, replace = false) => {
    if (!terminalId) return
    const prev = replace ? '' : (retained.get(terminalId) || '')
    const next = (prev + String(text || '')).slice(-TAIL_CAP)
    if (next) retained.set(terminalId, next)
    else retained.delete(terminalId)
    if (retained.size > 30) retained.delete(retained.keys().next().value)
  }

  class TerminalInstance {
    constructor(terminalId, element, ownerSessionId, initialText) {
      this.terminalId = terminalId
      this.element = element
      this.ownerSessionId = ownerSessionId
      this.term = new window.Terminal({
        cursorBlink: true,
        fontFamily: 'Consolas, "Cascadia Code", "SFMono-Regular", Menlo, monospace',
        fontSize: 12,
        lineHeight: 1.25,
        scrollback: 5000,
        theme: {
          background: '#181a22',
          foreground: '#d7daea',
          cursor: '#c9b8ff',
          selectionBackground: '#4b416f',
          black: '#1b1d28',
          red: '#f28b82',
          green: '#81c995',
          yellow: '#fdd663',
          blue: '#8ab4f8',
          magenta: '#c58af9',
          cyan: '#78d9ec',
          white: '#d7daea',
          brightBlack: '#6b7280',
          brightRed: '#f28b82',
          brightGreen: '#81c995',
          brightYellow: '#fdd663',
          brightBlue: '#8ab4f8',
          brightMagenta: '#c58af9',
          brightCyan: '#78d9ec',
          brightWhite: '#ffffff',
        },
      })
      this.fitAddon = new window.FitAddon.FitAddon()
      this.term.loadAddon(this.fitAddon)
      this.term.open(element)
      this.term.onData((data) => {
        if (typeof api !== 'function') return
        api('terminal_input', { terminalId, data }, ownerSessionId).catch((error) => {
          console.error('terminal input failed', error)
        })
      })
      this.term.onResize(({ cols, rows }) => {
        if (typeof api !== 'function' || !cols || !rows) return
        api('terminal_resize', { terminalId, cols, rows }, ownerSessionId).catch(() => {})
      })
      this.resizeObserver = new ResizeObserver(() => {
        cancelAnimationFrame(this.fitFrame)
        this.fitFrame = requestAnimationFrame(() => this.fit())
      })
      this.resizeObserver.observe(element)
      remember(terminalId, initialText, true)
      if (initialText) this.term.write(initialText)
      requestAnimationFrame(() => {
        this.fit()
        this.term.focus()
      })
    }

    fit() {
      try { this.fitAddon.fit() } catch {}
    }

    write(data) {
      remember(this.terminalId, data)
      this.term.write(data || '')
    }

    reset(text) {
      this.term.reset()
      remember(this.terminalId, text || '', true)
      if (text) this.term.write(text)
      this.fit()
    }

    clear() {
      this.term.clear()
      remember(this.terminalId, '', true)
      this.fit()
    }

    focus() {
      this.term.focus()
    }

    dispose() {
      cancelAnimationFrame(this.fitFrame)
      this.resizeObserver?.disconnect()
      this.term.dispose()
    }
  }

  window.TerminalModule = {
    mount(terminalId, element, ownerSessionId, initialText = '') {
      if (!terminalId || !element) return
      const existing = instances.get(terminalId)
      if (existing) {
        if (existing.element === element) {
          existing.fit()
          existing.focus()
          return
        }
        existing.dispose()
      }
      instances.set(terminalId, new TerminalInstance(terminalId, element, ownerSessionId, initialText))
    },
    write(terminalId, data) {
      instances.get(terminalId)?.write(data)
    },
    reset(terminalId, text) {
      instances.get(terminalId)?.reset(text)
    },
    clear(terminalId) {
      instances.get(terminalId)?.clear()
    },
    focus(terminalId) {
      instances.get(terminalId)?.focus()
    },
    fit(terminalId) {
      instances.get(terminalId)?.fit()
    },
    has(terminalId) {
      return instances.has(terminalId)
    },
    dispose(terminalId) {
      const instance = instances.get(terminalId)
      if (!instance) return
      instance.dispose()
      instances.delete(terminalId)
    },
    disposeAll() {
      for (const instance of instances.values()) instance.dispose()
      instances.clear()
    },
    // 最后一屏输出（xterm 销毁后仍可用）；显式关闭/清除记录时调用 forget。
    tail(terminalId) {
      return retained.get(terminalId) || ''
    },
    forget(terminalId) {
      retained.delete(terminalId)
    },
  }
})()
