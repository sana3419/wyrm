import { McpClient } from '@wyrm/mcp'
import { createDefaultTransport } from '../../extensions/mcp/runtime.js'

// User-triggered connectivity probe. It initializes and lists tools only; it
// never invokes a business tool, and always closes the transport/child process.
export async function probeMcp(entry, cwd) {
  const client = new McpClient({
    name: 'wyrm-connection-probe',
    version: '1.0.0',
    requestTimeoutMs: 5000,
    connectTimeoutMs: 5000,
  })
  let timer
  try {
    return await Promise.race([
      (async () => {
        await client.connect(createDefaultTransport(entry, cwd, undefined))
        const tools = await client.listTools()
        return { state: 'available', toolCount: tools.length }
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('连接超时（5 秒）')), 8000)
      }),
    ])
  } catch (e) {
    return { state: 'failed', error: String(e.message || e).slice(0, 300) }
  } finally {
    clearTimeout(timer)
    await client.close().catch(() => {})
  }
}