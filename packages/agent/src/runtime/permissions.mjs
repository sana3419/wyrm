export function risk(name, input, config) {
  // deny 名单最优先，full 也不能豁免（管理/Host 工具的 deny 必须有效）。
  if (config.deny?.includes(name)) return 'deny'
  // Fully trusted sessions delegate to the OS account. Read-only child
  // runtimes always supply their own read policy before reaching this point.
  if (config.mode === 'full') return false
  if (['read', 'ls', 'find', 'grep', 'search_workflows', 'list_peers', 'read_messages', 'send_message', 'update_plan', 'review_workspace', 'list_agent_presets'].includes(name))
    return false
  // The open read-only web contract stays available to research subagents in
  // read mode; interactive sessions approve it unless config.web opts out.
  if (name === 'ext_web_search' || name === 'ext_web_fetch') return config.mode === 'read' ? false : !config.web
  if (config.mode === 'read') return 'deny'
  // wyrm_manage / host_* 在工具内部按动作分级审批（敏感动作恒 ask，即使 full；
  // host 每次调用都 ask）。此处放行只为把审批交给工具自身；deny 名单仍最优先，
  // read 模式已在上面拒绝，只读会话根本不会注册这些工具。
  if (name === 'wyrm_manage' || name === 'host_read' || name === 'host_write' || name === 'host_bash') return false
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
