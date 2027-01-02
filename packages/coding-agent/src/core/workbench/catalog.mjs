import fs from 'node:fs'
import path from 'node:path'
import { loadSkills } from '../skills.js'

// Keep the public directory independent of the transport. Never pass raw server
// manifests, command arguments, environment variables or URL tokens to a client.
export function resourceCatalog(home, plugins) {
  const { skills } = loadSkills({
    cwd: home,
    agentDir: home,
    includeDefaults: false,
    skillPaths: [path.join(home, 'skills')],
  })
  const describeServer = (name, server, enabled = server.enabled !== false) => {
    let origin = ''
    if (server.url) {
      try {
        const url = new URL(server.url)
        if (['http:', 'https:'].includes(url.protocol)) origin = url.origin
      } catch {
        // A malformed manifest must not prevent other entries from being displayed.
      }
    }
    const transport = server.command ? 'stdio' : origin ? 'HTTP' : ''
    return { name, transport, origin, exposure: server.exposure, enabled }
  }
  const mcp = new Map(Object.entries(plugins.servers).map(([name, server]) => [name, describeServer(name, server)]))
  // Disabled servers are intentionally absent from the live registry. Keep their
  // sanitized manifest metadata visible so the management UI can re-enable them.
  const extensionsDir = path.join(home, 'extensions')
  if (fs.existsSync(extensionsDir)) {
    for (const entry of fs.readdirSync(extensionsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || /\.bak-\d+$/.test(entry.name)) continue
      try {
        const manifest = JSON.parse(fs.readFileSync(path.join(extensionsDir, entry.name, 'manifest.json'), 'utf8'))
        if (manifest?.kind === 'mcp' && manifest.id && manifest.server && !mcp.has(manifest.id))
          mcp.set(manifest.id, describeServer(manifest.id, manifest.server, manifest.enabled !== false))
      } catch {}
    }
  }
  const mcpItems = [...mcp.values()]
  return {
    skills: skills.map(({ name, description, filePath }) => ({ name, description, filePath })),
    mcp: mcpItems,
  }
}
