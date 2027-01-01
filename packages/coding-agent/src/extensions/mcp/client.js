// One-shot MCP tool call for the built-in web search/fetch MCP adapter. Connects,
// calls the named tool, and always closes the transport/child process.
import { McpClient } from '@wyrm/mcp'
import { createDefaultTransport } from './runtime.js'

export async function callMcpTool(server, tool, args, signal, cwd = process.cwd()) {
  const client = new McpClient({ name: 'wyrm-web-adapter', version: '1.0.0', requestTimeoutMs: 60000, connectTimeoutMs: 8000 })
  try {
    await client.connect(createDefaultTransport({ name: 'web-adapter', config: server, source: 'web-adapter' }, cwd, undefined))
    return await client.callTool(tool, args, signal ? { signal } : {})
  } finally {
    await client.close().catch(() => {})
  }
}