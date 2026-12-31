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
  const mcp = Object.entries(plugins.servers).map(([name, server]) => {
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
    return {
      name,
      transport,
      origin,
      exposure: server.exposure,
      enabled: server.enabled !== false,
    }
  })
  return {
    skills: skills.map(({ name, description, filePath }) => ({ name, description, filePath })),
    mcp,
  }
}
