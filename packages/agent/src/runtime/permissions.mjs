export function risk(name, input, config) {
  // Fully trusted sessions delegate to the OS account. Read-only child
  // runtimes always supply their own read policy before reaching this point.
  if (config.mode === 'full') return false
  if (config.deny?.includes(name)) return 'deny'
  if (['read', 'ls', 'find', 'grep', 'search_workflows', 'list_peers', 'read_messages', 'send_message', 'update_plan', 'review_workspace'].includes(name))
    return false
  // The open read-only web contract stays available to research subagents in
  // read mode; interactive sessions approve it unless config.web opts out.
  if (name === 'ext_web_search' || name === 'ext_web_fetch') return config.mode === 'read' ? false : !config.web
  if (config.mode === 'read') return 'deny'
  if (config.allow?.includes(name)) return false
  if (name === 'save_workflow' || name === 'run_workflow') return false
  if (name === 'bash') {
    const safe = /^(pwd|ls( -[alh]+)?|git (status|diff|log)( --short| --stat| --oneline)?)$/.test(
      input.command?.trim(),
    )
    return config.shell || !safe
  }
  return ['write', 'edit'].includes(name) ? config.write : true
}
