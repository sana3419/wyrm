import fs from 'node:fs'
import { spawn } from 'node:child_process'

export function loadHooks(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    const clean = {}
    for (const event of ['pre_tool', 'post_tool', 'session_end']) {
      if (!Array.isArray(value[event])) continue
      clean[event] = value[event]
        .map((h) => {
          if (typeof h === 'string') return h
          if (h && typeof h.command === 'string' && h.command.trim())
            return { command: h.command, args: Array.isArray(h.args) ? h.args.filter((x) => typeof x === 'string') : [], timeoutMs: Math.min(Math.max(Number(h.timeoutMs) || 5000, 100), 60000) }
          return null
        })
        .filter(Boolean)
    }
    return clean
  } catch {
    return {}
  }
}

// Hooks are advisory: a failing or timing-out script never breaks the session
// or blocks later hooks. Abort stops the remaining chain.
export async function runHooks(config, event, payload, signal) {
  for (const hook of config?.[event] || []) {
    if (signal?.aborted) break
    await new Promise((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve()
      }
      const child = spawn(hook.command, hook.args || [], { cwd: hook.cwd, stdio: ['pipe', 'pipe', 'pipe'], signal })
      const timer = setTimeout(() => child.kill('SIGKILL'), hook.timeoutMs)
      child.on('error', done)
      child.on('close', done)
      child.stdin.on('error', done)
      child.stdin.end(JSON.stringify(payload))
    })
  }
}