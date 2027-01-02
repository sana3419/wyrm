import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { Type } from 'typebox'
import { createJiti } from 'jiti'
import { check, load, save } from '@wyrm/agent-core/runtime'
import { getMcpToolExposure, loadMcpConfig } from '../../extensions/mcp/config.js'
import { validateDeclarativeManifest } from '../flow/plugin.mjs'
import { registerBuiltinWeb } from './websearch.mjs'
const jitiOptions = { moduleCache: false, fsCache: false }
let jiti = createJiti(import.meta.url, jitiOptions)

const FLOW_WORKFLOW_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const FLOW_KEY_ESCAPES = { _: '_u', '-': '_h', '.': '_d' }

// Published Flow IDs may contain '-', '_' or '.'. Escape all three so distinct
// workflow IDs cannot collapse onto the same Agent tool key.
export function flowToolKey(workflowId) {
  const id = typeof workflowId === 'string' ? workflowId : ''
  check(FLOW_WORKFLOW_ID.test(id) && !id.includes('..'), 'Flow workflow ID 无效')
  const key = 'wf_' + id.replace(/[_.-]/g, (char) => FLOW_KEY_ESCAPES[char])
  check(/^[A-Za-z_][A-Za-z0-9_]{0,54}$/.test(key), 'Flow 工具 key 无效或过长')
  return key
}

// Only the exact, user-selected read tools are reachable through the research
// aliases. A broken mapping must not silently send a query to a different provider.
const argumentsByRole = { search: 'query', fetch: 'url' }
async function callResearchTool(binding, entry, value, cwd, signal) {
  check(typeof value === 'string' && value.trim(), '请提供检索词或网址')
  check(entry && entry.config.enabled !== false && getMcpToolExposure(entry.config, binding.tool) !== 'hidden',
    '研究 MCP 工具不可用，请检查服务、工具和启用状态')
  const [{ McpClient }, { createDefaultTransport }] = await Promise.all([
    import('@wyrm/mcp'), import('../../extensions/mcp/runtime.js'),
  ])
  const stop = AbortSignal.any([signal, AbortSignal.timeout(65000)])
  stop.throwIfAborted()
  const client = new McpClient({ name: 'wyrm-research', version: '1.0.0', connectTimeoutMs: 10000, requestTimeoutMs: 60000 })
  const close = () => client.close().catch(() => {})
  stop.addEventListener('abort', close, { once: true })
  try {
    await client.connect(createDefaultTransport(entry, cwd, undefined))
    const tool = (await client.listTools({ signal: stop })).find((t) => t.name === binding.tool)
    check(tool, 'MCP 服务未提供所选研究工具：' + binding.tool)
    check(tool.annotations?.readOnlyHint !== false && tool.annotations?.destructiveHint !== true, '研究工具必须是只读工具')
    const result = await client.callTool(binding.tool, { [binding.argument]: value.trim() }, { signal: stop })
    const text = result.content?.filter((x) => x.type === 'text').map((x) => x.text).join('\n') || ''
    check(!result.isError, text.slice(0, 500) || 'MCP 研究工具调用失败')
    return result.structuredContent ?? text
  } finally {
    stop.removeEventListener('abort', close)
    await close()
  }
}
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
      err.push(b)
      errLen += b.length
      while (errLen > 65536) {
        const drop = Math.min(errLen - 65536, err[0].length)
        if (drop === err[0].length) err.shift()
        else err[0] = err[0].subarray(drop)
        errLen -= drop
      }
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
  let flowRunner = null
  const researchFile = path.join(home, 'config', 'research-tools.json')
  const researchTools = () => {
    const cfg = load(researchFile, {})
    return { search: cfg?.search ?? null, fetch: cfg?.fetch ?? null }
  }
  function setResearchTools(patch) {
    check(patch && typeof patch === 'object', '请提供研究工具配置')
    const next = researchTools()
    const configured = loadMcpConfig({ agentDir: dir, cwd: home, projectTrusted: false }).servers
    for (const [role, fallback] of Object.entries(argumentsByRole)) {
      if (!Object.hasOwn(patch, role)) continue
      const value = patch[role]
      if (value === null) { next[role] = null; continue }
      const server = String(value?.server || '').trim()
      const tool = String(value?.tool || '').trim()
      const argument = String(value?.argument || '').trim() || fallback
      const config = configured.find((entry) => entry.name === server)?.config
      check(servers[server] && config && config.enabled !== false, '请先配置并启用对应 MCP 服务')
      check(tool && tool.length <= 256 && /^[\w.-]{1,128}$/.test(argument), '请填写 MCP 工具名与参数名')
      check(getMcpToolExposure(config, tool) !== 'hidden', '不可绑定隐藏的 MCP 工具')
      next[role] = { server, tool, argument }
    }
    save(researchFile, next)
    return next
  }
  // Resolve by manifest identity, never by an assumed folder name. Re-read
  // before mutations so moved, replaced or duplicate IDs cannot target a peer.
  function manifestPath(id, kind) {
    let found
    for (const folder of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!folder.isDirectory() && !folder.isSymbolicLink()) continue
      const file = path.join(dir, folder.name, 'manifest.json')
      if (!fs.existsSync(file)) continue
      let manifest
      try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { continue }
      if (manifest?.id !== id) continue
      if (found || folder.isSymbolicLink() || !fs.lstatSync(file).isFile() || (kind && manifest.kind !== kind)) return undefined
      found = file
    }
    return found
  }
  function discover() {
    // Rebuild the loader and version ESM entry URLs so upgrades and rollbacks
    // never invoke the previously cached module.
    jiti = createJiti(import.meta.url, jitiOptions)
    nodes.clear()
    tools.clear()
    hooks.clear()
    entries.length = 0
    for (const k of Object.keys(servers)) delete servers[k]
    const manifests = fs.readdirSync(dir, { withFileTypes: true })
      .filter((item) => (item.isDirectory() || item.isSymbolicLink()) && !/\.bak-\d+$/.test(item.name))
      .map(({ name }) => ({ name, m: load(path.join(dir, name, 'manifest.json')) }))
    const ids = new Map()
    const errors = []
    for (const { m } of manifests) if (m) ids.set(m.id, (ids.get(m.id) || 0) + 1)
    for (const { name, m } of manifests) {
      const folder = path.join(dir, name)
      try {
        if (!m) continue
        // Search/fetch are built into the base now; legacy extension copies are
        // ignored so they can neither shadow nor duplicate the built-in tools.
        if (['web-search', 'web-fetch'].includes(m.id) || ['web_search', 'web_fetch'].includes(m.key)) continue
        check(typeof m.id === 'string' && /^[\w.-]+$/.test(m.id) && m.kind, '扩展清单无效')
        check(ids.get(m.id) === 1, '扩展 ID 重复：' + m.id)
        // 声明式指令插件：纯数据（只读校验，不加载入口/不注册节点、工具、hook）；禁用时仍列出以便管理。
        if (m.kind === 'instructions') {
          const v = validateDeclarativeManifest(m)
          check(v.ok, v.diagnostics[0]?.message || '声明式插件清单无效')
          entries.push({ id: m.id, kind: 'instructions', key: m.key || m.id, enabled: m.enabled !== false, scope: 'user' })
          continue
        }
        // Disabled extensions stay listed (so they can be re-enabled) but register
        // no nodes/tools/hooks.
        if (m.enabled === false) { entries.push({ id: m.id, kind: m.kind, key: m.key || m.id, enabled: false }); continue }
        if (m.kind === 'mcp') {
          check(/^[\w-]+$/.test(m.id), 'MCP 服务名称仅允许字母、数字、下划线和连字符')
          servers[m.id] = { exposure: 'direct', ...m.server }
        } else if (m.kind === 'hook') {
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
          if (m.runtime === 'flow') {
            check(m.kind === 'tool', 'Flow 仅支持发布为工具')
            check(!Array.isArray(m.nodes), 'Flow 发布清单不能声明 nodes')
            const expectedKey = flowToolKey(m.workflow)
            check(defs[0]?.key === expectedKey, 'Flow 工具 key 与 workflow 不匹配')
          }
          for (const def of defs) {
            const key = def.key
            if (m.runtime !== 'flow') check(typeof def.entry === 'string' && def.entry, '缺少入口')
            if (m.kind === 'tool') check(/^[A-Za-z_][A-Za-z0-9_]{0,54}$/.test(key), '工具名格式错误')
            check(!nodes.has(key) && !['files', 'stats', 'report'].includes(key), '重复节点 ' + key)
            const limit = def.timeoutMs || m.timeoutMs || 30000
            check(Number.isSafeInteger(limit) && limit > 0 && limit <= 2147483647, '扩展超时时间无效')
            const handler = async (inputs, n, signal, ctx) => {
              const stop = ctx?.signal === signal ? signal : AbortSignal.any([AbortSignal.timeout(limit), signal])
              const data = { inputs, params: n.params || {}, ...(ctx ? { runParams: ctx.params } : {}) }
              // Subprocess adapters speak JSON over stdin/stdout; the live ctx
              // (spawn, artifacts) is only available to the JS/TS track.
              if (m.runtime === 'subprocess') return subprocess(folder, { ...m, entry: def.entry }, data, stop)
              if (m.runtime === 'flow') {
                check(flowRunner, 'Flow 运行器未就绪')
                return flowRunner(m.workflow, n.params || {}, {
                  signal: stop,
                  cwd: ctx?.cwd,
                  runId: ctx?.runId,
                  owner: ctx?.owner,
                  environmentId: ctx?.environmentId,
                  model: ctx?.model,
                })
              }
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
                    const entryPath = path.resolve(folder, def.entry)
                    const entryUrl = pathToFileURL(entryPath)
                    const stat = fs.statSync(entryPath)
                    entryUrl.searchParams.set('wyrm', `${m.version || 1}-${stat.mtimeMs}-${stat.size}`)
                    const mod = /\.mjs$/.test(entryPath)
                      ? await import(entryUrl.href)
                      : await jiti.import(entryUrl.href)
                    stop.throwIfAborted()
                    return mod.default(data, stop, ctx)
                  })(),
                ])
              } finally {
                stop.removeEventListener('abort', rejectAbort)
              }
            }
            handler.timeoutMs = limit
            nodes.set(key, handler)
            if (m.kind === 'tool') tools.set(key, { ...m, ...def })
          }
        }
        entries.push({ id: m.id, kind: m.kind, key: m.key || m.id, enabled: true })
      } catch (e) {
        const error = { id: m?.id || name, error: e.message }
        entries.push(error)
        errors.push(error)
      }
    }
    registerBuiltinWeb({ nodes, tools, entries }, home)
    const output = path.join(dir, 'mcp.json')
    if (Object.keys(servers).length || fs.existsSync(output)) save(output, { mcpServers: servers })
    return errors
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
        async execute(_, args, signal, _update, context) {
          const model = context?.model ? context.model.provider + '/' + context.model.id : undefined
          const result = await handler([], { params: args.params }, signal || new AbortController().signal, {
            cwd: context?.cwd,
            sessionId: context?.sessionId,
            owner: context?.sessionId,
            environmentId: context?.environmentId,
            model,
          })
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
    setFlowRunner: (fn) => { flowRunner = fn },
    discover,
    manifestPath,
    researchTools,
    setResearchTools,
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
