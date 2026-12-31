import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { Type } from 'typebox'
import { createJiti } from 'jiti'
import { check, load, save } from '@wyrm/agent-core/runtime'
import { loadMcpConfig } from '../../extensions/mcp/config.js'
import { registerBuiltinWeb } from './websearch.mjs'
const jitiOptions = { moduleCache: true }
let jiti = createJiti(import.meta.url, jitiOptions)
function subprocess(dir, m, payload, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(m.entry, m.args || [], { cwd: dir, signal, stdio: ['pipe', 'pipe', 'pipe'] })
    // Buffer chunks and decode once: per-chunk toString splits multi-byte
    // UTF-8 characters across chunk boundaries into mojibake.
    const out = [],
      err = []
    let outLen = 0
    let errLen = 0
    child.on('error', reject)
    child.stdin.on('error', reject)
    child.stdout.on('data', (b) => {
      out.push(b)
      outLen += b.length
      if (outLen > 2000000) child.kill('SIGKILL')
    })
    child.stderr.on('data', (b) => {
      // Bound stderr accumulation so a flood of concurrent errors cannot grow
      // memory without limit; keep the tail for the error message.
      errLen += b.length
      if (errLen <= 65536) err.push(b)
    })
    child.once('close', (code) => {
      const output = Buffer.concat(out).toString('utf8')
      const error = Buffer.concat(err).toString('utf8').slice(-4096)
      if (code !== 0) return reject(Error(error || '子进程退出 ' + code))
      try {
        resolve(JSON.parse(output))
      } catch {
        resolve(output)
      }
    })
    child.stdin.end(JSON.stringify(payload))
  })
}
export function registry(home) {
  const dir = path.join(home, 'extensions')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const nodes = new Map(),
    tools = new Map(),
    hooks = new Map(),
    entries = [],
    servers = Object.create(null)
  function discover() {
    // Modules stay cached between calls for speed; a rescan rebuilds the
    // loader so edited extensions are picked up on refresh.
    jiti = createJiti(import.meta.url, jitiOptions)
    nodes.clear()
    tools.clear()
    hooks.clear()
    entries.length = 0
    for (const k of Object.keys(servers)) delete servers[k]
    for (const name of fs.readdirSync(dir)) {
      const folder = path.join(dir, name)
      try {
        if (!fs.statSync(folder).isDirectory()) continue
        const m = load(path.join(folder, 'manifest.json'))
        if (!m) continue
        // Search/fetch are built into the base now; legacy extension copies are
        // ignored so they can neither shadow nor duplicate the built-in tools.
        if (['web-search', 'web-fetch'].includes(m.id) || ['web_search', 'web_fetch'].includes(m.key)) continue
        check(/^[\w.-]+$/.test(m.id) && m.kind, '扩展清单无效')
        // Disabled extensions stay listed (so they can be re-enabled) but register
        // no nodes/tools/hooks.
        if (m.enabled === false) { entries.push({ id: m.id, kind: m.kind, key: m.key || m.id, enabled: false }); continue }
        if (m.kind === 'mcp') servers[m.id] = { exposure: 'direct', ...m.server }
        else if (m.kind === 'hook') {
          check(Array.isArray(m.events) && m.events.length, 'Hook 必须声明 events')
          check(m.runtime === 'subprocess' && typeof m.entry === 'string' && m.entry, 'Hook 仅支持 subprocess 入口')
          hooks.set(m.id, {
            id: m.id,
            folder,
            events: m.events.filter((e) => ['pre_tool', 'post_tool', 'session_end'].includes(e)),
            entry: m.entry,
            args: Array.isArray(m.args) ? m.args : [],
            timeoutMs: m.timeoutMs || 5000,
          })
        } else {
          // One manifest may register a whole node pack: m.nodes = [{key, entry, ...}].
          const defs = Array.isArray(m.nodes)
            ? m.nodes
            : [{ key: m.key || m.id, entry: m.entry, name: m.name, description: m.description }]
          for (const def of defs) {
            const key = def.key
            check(typeof def.entry === 'string' && def.entry, '缺少入口')
            if (m.kind === 'tool') check(/^[A-Za-z_][A-Za-z0-9_]{0,54}$/.test(key), '工具名格式错误')
            check(!nodes.has(key) && !['files', 'stats', 'report'].includes(key), '重复节点 ' + key)
            nodes.set(key, async (inputs, n, signal, ctx) => {
              const limit = def.timeoutMs || m.timeoutMs || 30000
              const timeout = AbortSignal.timeout(limit)
              const stop = AbortSignal.any([timeout, signal])
              const data = { inputs, params: n.params || {} }
              // Subprocess adapters speak JSON over stdin/stdout; the live ctx
              // (spawn, artifacts) is only available to the JS/TS track.
              if (m.runtime === 'subprocess') return subprocess(folder, { ...m, entry: def.entry }, data, stop)
              stop.throwIfAborted()
              let rejectAbort
              const aborted = new Promise((_, reject) => {
                rejectAbort = () => reject(stop.reason)
              })
              stop.addEventListener('abort', rejectAbort, { once: true })
              try {
                return await Promise.race([
                  aborted,
                  (async () => {
                    const mod = await jiti.import(path.resolve(folder, def.entry))
                    stop.throwIfAborted()
                    return mod.default(data, stop, ctx)
                  })(),
                ])
              } finally {
                stop.removeEventListener('abort', rejectAbort)
              }
            })
            if (m.kind === 'tool') tools.set(key, { ...m, ...def })
          }
        }
        entries.push({ id: m.id, kind: m.kind, key: m.key || m.id, enabled: true })
      } catch (e) {
        entries.push({ id: name, error: e.message })
      }
    }
    registerBuiltinWeb({ nodes, tools, entries }, home)
    const output = path.join(dir, 'mcp.json')
    if (Object.keys(servers).length || fs.existsSync(output)) save(output, { mcpServers: servers })
  }
  discover()
  // Only user-defined business tools use the extension API.
  function businessTools(api) {
    for (const [key, m] of tools) {
      const handler = nodes.get(key)
      api.registerTool({
        name: 'ext_' + key,
        label: m.name || key,
        description: m.description || m.name || key,
        parameters: Type.Object({ params: Type.Record(Type.String(), Type.Unknown()) }),
        async execute(_, args, signal) {
          const result = await handler([], { params: args.params }, signal || new AbortController().signal)
          return {
            content: [
              { type: 'text', text: typeof result === 'string' ? result : (JSON.stringify(result) ?? '') },
            ],
            details: { result },
          }
        },
      })
    }
  }
  return {
    discover,
    nodes,
    entries,
    servers,
    tools,
    hooks,
    businessTools,
    loadConfig: (ctx) => loadMcpConfig({ agentDir: dir, cwd: ctx.cwd, projectTrusted: false }),
  }
}

// Business adapters are loaded on demand, never as a prerequisite of native tools.
export async function businessFactories(registry, allowMcp = true) {
  const factories = []
  if (allowMcp && Object.keys(registry.servers).length) {
    const { createMcpExtension } = await import('../../extensions/mcp/index.js')
    factories.push(createMcpExtension({ loadConfig: registry.loadConfig }))
  }
  if (registry.tools.size) factories.push(registry.businessTools)
  return factories
}
