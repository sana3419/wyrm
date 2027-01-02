// Wyrm 统一管理 API：UI（POST /action）与 Agent（wyrm_manage 工具）共用同一
// action() 入口。本模块只做目录、校验、审批分级、脱敏与生效说明，不复制业务逻辑。
import { Type } from 'typebox'
import { check } from '@wyrm/agent-core/runtime'
import { clampPermission } from './branches.mjs'

// ── 动作目录 ────────────────────────────────────────────────────────────────
// 与 http.mjs 的 SERVER_ACTIONS 一一对应（模块加载时互相校验，防止漂移）。
// scope: internal=Wyrm 自身状态/配置；workspace=会话所属运行环境内的资源。
// sensitive: true 恒需用户审批；'credentials'/'permission' 表示参数命中凭据/权限
// 字段时才升级为敏感（isSensitive 判定）。readonly 仅标注纯查询。
const A = (name, category, scope, sensitive, summary, params, readonly = false) =>
  ({ name, category, scope, sensitive, summary, params, readonly })

export const MANAGEMENT_CATALOG = [
  // 会话
  A('new', 'sessions', 'internal', false, '在已有工作区新建空白会话', '{cwd, environmentId?, independent?, branch?}'),
  A('create_and_prompt', 'sessions', 'internal', false, '新建会话并立即发送首条消息（消耗模型额度，异步启动）', '{cwd, text, environmentId?, model?, draftId?, preferences?, independent?, branch?, createBranch?}'),
  A('search_sessions', 'sessions', 'internal', false, '按关键词搜索会话标题与消息', '{query, includeArchived?, cwd?, environmentId?, limit?, cursor?}', true),
  A('session_settings', 'sessions', 'internal', 'permission', '修改会话偏好；permissionMode/write/shell/web 属权限字段需审批，运行中禁止改权限', '{patch:{thinkingLevel?, outputStyle?, permissionMode?, write?, shell?, web?}, model?}'),
  A('pin', 'sessions', 'internal', false, '收藏/取消收藏会话', '{value:boolean}'),
  A('archive', 'sessions', 'internal', false, '归档/取消归档会话（运行中不可归档）', '{value:boolean}'),
  A('trash_session', 'sessions', 'internal', false, '移入回收站（软删除，可恢复）', '{}'),
  A('delete_session', 'sessions', 'internal', true, '永久删除会话及其记录（不可恢复）', '{permanent:true, branchHandling:"promote"|"delete"}'),
  A('restore_session', 'sessions', 'internal', false, '从回收站恢复会话', '{}'),
  A('purge_session', 'sessions', 'internal', true, '彻底清除会话（回收站内或显式 permanent:true）', '{permanent?:true, branchHandling?}'),
  A('empty_trash', 'sessions', 'internal', true, '清空回收站，永久删除全部已删会话', '{permanent:true}'),
  A('clear_session', 'sessions', 'internal', true, '清空会话全部消息/计划/子代理记录（保留会话壳）', '{}'),
  A('move_session', 'sessions', 'internal', false, '移动会话到分区', '{sectionId:string|null}'),
  A('reorder_sessions', 'sessions', 'internal', false, '调整会话排序', '{ids:string[]}'),
  A('rename', 'sessions', 'internal', false, '重命名会话', '{title}'),
  A('model', 'sessions', 'internal', false, '切换会话模型（本轮结束后可切换）', '{key:"provider/model" 或 ""}'),
  A('mark_read', 'sessions', 'internal', false, '标记会话已读进度', '{throughRevision:number}'),
  A('export_session', 'sessions', 'internal', false, '导出当前分支转录', '{format?:"markdown"|"jsonl", includeTools?:boolean}', true),
  A('child_log', 'sessions', 'internal', false, '读取子代理日志', '{child:子代理ID}', true),
  A('session_cwd', 'sessions', 'workspace', true, '切换会话工作目录（空闲会话）', '{cwd:绝对路径}'),
  A('fork', 'sessions', 'internal', false, '派生会话分支', '{mode:"blank"|"full", title?}'),
  A('edit_message', 'sessions', 'internal', true, '改写历史用户消息并重发（截断其后对话）', '{messageId, text}'),
  A('fork_at', 'sessions', 'internal', false, '从指定消息处派生分支', '{messageId, position:"after"}'),
  A('prompt', 'sessions', 'internal', false, '向会话发送消息（会话空闲时；消耗模型额度）', '{text}'),
  A('start_child', 'sessions', 'internal', false, '启动子代理执行独立任务', '{task, name, permission?:"inherit"|"read"|"ask"|"full", presetId?}'),
  A('agent_preset_list', 'config', 'internal', false, '列出 Agent 角色预设', '{}'),
  A('agent_preset_save', 'config', 'internal', true, '新建/更新 Agent 预设（提示词、模型、权限、输出格式）', '{preset:{id?,name,description?,model?,effort?,permission?,systemPrompt,outputFormat?,enabled?}}'),
  A('agent_preset_delete', 'config', 'internal', true, '删除 Agent 预设', '{id}'),
  A('agent_preset_duplicate', 'config', 'internal', true, '复制 Agent 预设', '{id}'),
  A('agent_preset_restore_builtin', 'config', 'internal', true, '恢复缺失的内置 Agent 预设', '{}'),
  // 模型供应商（返回值只含 hasKey/headerNames，密钥永不回传）
  A('provider_list', 'providers', 'internal', false, '列出模型供应商（已脱敏：hasKey/headerNames）', '{}', true),
  A('provider_save', 'providers', 'internal', true, '新建/更新供应商与模型（key/headers 为凭据）', '{id, create?, name?, baseUrl, api?, key?, clearKey?, headers?, models?:[{id,...}]}'),
  A('provider_delete', 'providers', 'internal', true, '删除供应商及其凭据', '{id}'),
  A('provider_models', 'providers', 'internal', 'credentials', '发现上游模型列表（携带 key/headers 时需审批）', '{id?, baseUrl?, api?, key?, headers?}'),
  A('provider_test', 'providers', 'internal', 'credentials', '测试供应商连通性（携带 key/headers 时需审批）', '{id?, baseUrl?, api?, key?, headers?, model?}'),
  A('provider_refresh_capabilities', 'providers', 'internal', false, '重新发现已存供应商的模型能力', '{id}'),
  A('configure', 'providers', 'internal', true, '快捷保存兼容接口并设为会话模型（含密钥）', '{url, key, model}'),
  // 配置（权限策略字段一律审批，Agent 不能借修改策略绕过审批）
  A('settings', 'config', 'internal', true, '设置全局权限策略（mode/write/shell/web）', '{mode:"ask"|"read"|"plan"|"full", write:boolean, shell:boolean, web:boolean}'),
  A('settings_update', 'config', 'internal', 'permission', '更新工作台设置；mode/write/shell/web/allow/deny 属权限字段需审批', '{mode?, write?, shell?, web?, allow?, deny?, outputStyle?, concurrency?, maxDepth?, autoTitle?, notifications?, retry?, defaultWorktree?, worktreeRoot?, branchPrefix?, protectedBranches?, defaultModel?, modelDefaults?:{chat?,flow?,title?,summary?,image?,video?,tts?,asr?}, defaultThinking?}'),
  A('workspace_settings', 'config', 'internal', 'permission', '更新工作区偏好（键为 environmentId::cwd）；patch.permissionMode 需审批', '{cwd, patch:{permissionMode?, thinkingLevel?, outputStyle?}, environmentId?}'),
  A('backup_config', 'config', 'internal', false, '导出 workspace.json 备份（不含凭据）', '{}', true),
  A('refresh', 'config', 'internal', false, '重新扫描扩展/工作流/技能目录', '{section?:"mcp"|"flows"}'),
  A('research_tools', 'config', 'internal', true, '配置深度研究使用的搜索/抓取工具绑定', '{tools}'),
  // MCP
  A('mcp', 'mcp', 'internal', true, '注册或更新 MCP 服务（stdio 命令或 HTTP 地址）', '{name, transport:"stdio"|"http", command?, args?, url?, exposure?, update?, enabled?}'),
  A('mcp_inspect', 'mcp', 'internal', false, '读取 MCP 服务配置', '{name}', true),
  A('mcp_set_enabled', 'mcp', 'internal', false, '启用或停用 MCP 服务', '{name, enabled:boolean}', true),
  A('mcp_delete', 'mcp', 'internal', true, '注销 MCP 服务（保留可恢复备份）', '{name}'),
  A('test_mcp', 'mcp', 'internal', false, '探测 MCP 服务连通性与工具列表', '{name}', true),
  // Skills
  A('skill', 'skills', 'internal', true, '新建技能（SKILL.md）', '{name:小写连字符, body}'),
  A('skill_delete', 'skills', 'internal', true, '移除技能及其目录', '{name}'),
  A('read_skill', 'skills', 'internal', false, '读取技能正文与版本', '{name}', true),
  A('save_skill', 'skills', 'internal', true, '保存技能正文（版本冲突校验）', '{name, body, expectedVersion?}'),
  // Hooks（引用已注册扩展，子进程在 Host 执行）
  A('hooks', 'hooks', 'internal', true, '配置事件钩子绑定（pre_tool/post_tool/session_end）', '{config:JSON字符串}'),
  A('read_hooks', 'hooks', 'internal', false, '读取钩子配置与可用 Hook 扩展', '{}', true),
  // 扩展
  A('extension_toggle', 'extensions', 'internal', true, '启用/停用扩展', '{id, enabled:boolean}'),
  // 工作流
  A('workflow', 'workflows', 'internal', false, '保存工作流模板', '{data:{name, nodes:[{id,kind,title}], edges:[{from,to}]}}'),
  A('search', 'workflows', 'internal', false, '搜索工作流模板', '{query}', true),
  A('history', 'workflows', 'internal', false, '查看工作流运行记录', '{run:运行ID}', true),
  A('run', 'workflows', 'internal', false, '执行工作流（会话忙时自动排队）', '{workflow:模板ID, params?, filter?, background?}'),
  A('resume', 'workflows', 'internal', false, '续跑未完成的工作流（限原环境）', '{run:运行ID}'),
  A('create_and_run', 'workflows', 'internal', false, '新建会话并立即执行工作流', '{cwd, workflow, environmentId?, params?, model?}'),
  // Git（会话所属运行环境内）
  A('git_branches', 'git', 'workspace', false, '列出分支与仓库根', '{cwd?, environmentId?}', true),
  A('git_create_branch', 'git', 'workspace', true, '创建并切换到新分支', '{cwd?, name, environmentId?}'),
  A('git_checkout', 'git', 'workspace', true, '切换分支（会话空闲时）', '{name}'),
  A('git_changes', 'git', 'workspace', false, '查看变更（uncommitted/commit/session）', '{scope?: uncommitted|session|commit, commit?, file?, offset?, listOnly?, recent?}', true),
  A('create_worktree', 'git', 'workspace', true, '为会话创建独立 worktree 工作目录', '{branch?}'),
  A('cleanup_worktree', 'git', 'workspace', true, '清理会话 worktree（占用/未提交检查）', '{expectedPath}'),
  // 终端（会话所属运行环境内）
  A('terminal_open', 'terminal', 'workspace', true, '打开会话终端', '{expectedCwd?}'),
  A('terminal_input', 'terminal', 'workspace', true, '向终端写入输入（可执行任意命令）', '{terminalId, data, expectedCwd?}'),
  A('terminal_resize', 'terminal', 'workspace', false, '调整终端尺寸', '{terminalId, cols, rows}'),
  A('terminal_close', 'terminal', 'workspace', true, '关闭终端', '{terminalId}'),
  A('terminal_read', 'terminal', 'workspace', false, '读取终端输出', '{terminalId, lines?}', true),
  A('terminal_list', 'terminal', 'workspace', false, '列出会话终端', '{}', true),
  // 文件（会话所属运行环境内）
  A('list_files', 'files', 'workspace', false, '列出工作区文件', '{relativePath?, cursor?}', true),
  A('preview_file', 'files', 'workspace', false, '预览工作区文件内容', '{relativePath, offset?}', true),
  A('attach_file', 'files', 'workspace', false, '获取工作区文件元信息', '{relativePath}', true),
  A('download_file', 'files', 'workspace', false, '下载工作区文件（base64）', '{relativePath, environmentId?}', true),
  A('upload_file', 'files', 'workspace', true, '上传文件到工作区（覆盖需确认）', '{relativePath, data, overwrite?}'),
  A('transfer_file', 'files', 'workspace', true, '跨环境文件中转（Host 中继）', '{fromEnvironmentId, fromPath, toEnvironmentId, toPath, overwrite?}'),
  A('create_branch_advanced', 'branches', 'workspace', false, '创建会话分支（可选独立Worktree/未提交继承/环境/权限）', '{mode, title?, workspace?, environmentId?, model?, thinkingLevel?, permission?, start?, task?}'),
  A('branch_task_save', 'branches', 'internal', false, '暂存或更新分支任务（不执行）', '{sessionId, task}'),
  A('branch_task_run', 'branches', 'internal', false, '执行分支已暂存任务', '{sessionId}'),
  A('branch_task_clear', 'branches', 'internal', false, '清除分支暂存任务', '{sessionId}'),
  A('branch_diff', 'branches', 'workspace', false, '查看分支相对起点的成果', '{sessionId?}', true),
  A('check_conflicts', 'branches', 'workspace', false, '预检分支成果应用到目标的冲突', '{sessionId, targetSessionId?}', true),
  A('apply_branch', 'branches', 'workspace', true, '应用分支成果到目标工作区（需审批）', '{sessionId, targetSessionId?, overwrite?}'),
  A('attachment_add', 'attachments', 'internal', false, '添加聊天附件到 Host 存储', '{name, mimeType, data(base64), source?, originalPath?, environmentId?}'),
  A('attachment_list', 'attachments', 'internal', false, '列出聊天附件', '{ids?}', true),
  A('attachment_read', 'attachments', 'internal', false, '读取附件内容', '{id, maxBytes?}', true),
  A('attachment_remove', 'attachments', 'internal', true, '移除附件（检查跨会话引用）', '{id}'),
  A('attachment_materialize', 'attachments', 'workspace', true, '受控落地附件到目标环境（需审批）', '{id, environmentId?, path}'),
  A('list_branches', 'branches', 'workspace', false, '查看本会话树分支及状态', '{}', true),
  A('inspect_branch', 'branches', 'workspace', false, '查看分支任务/成果/状态', '{sessionId}', true),
  A('wait_branch', 'branches', 'workspace', false, '事件驱动等待分支完成', '{sessionIds, mode?, timeoutMs?}', true),
  A('stop_branch', 'branches', 'workspace', false, '停止自己委派的分支', '{sessionId}'),
  A('settings_get', 'config', 'internal', false, '读取全局设置/权限默认/界面偏好', '{}', true),
  A('app_update_check', 'config', 'internal', false, '检查 GitHub Releases 中的 Wyrm 更新', '{}', true),
  A('model_restore_auto', 'providers', 'internal', true, '恢复模型自动识别（清除手动/legacy覆盖）', '{providerId, modelId, fields?}'),
  A('capability_search', 'flow', 'internal', false, '搜索可用能力', '{query?}', true),
  A('capability_describe', 'flow', 'internal', false, '查看能力Schema/权限', '{id}', true),
  A('capability_invoke', 'flow', 'workspace', true, '调用能力（同一处理器+授权）', '{id, params}'),
  A('flow_list', 'flow', 'internal', false, '列出工作流', '{}', true),
  A('flow_run_list', 'flow', 'internal', false, '列出工作流运行记录', '{}', true),
  A('flow_run_get', 'flow', 'internal', false, '查看工作流运行/恢复状态', '{runId}', true),
  A('flow_versions', 'flow', 'internal', false, '列出工作流历史版本', '{id}', true),
  A('flow_version_get', 'flow', 'internal', false, '读取指定工作流版本', '{id, version}', true),
  A('flow_restore', 'flow', 'workspace', true, '恢复工作流历史版本（生成新版本）', '{id, version}'),
  A('flow_save', 'flow', 'internal', false, '保存工作流(校验)', '{workflow}'),
  A('flow_validate', 'flow', 'internal', false, '校验工作流', '{workflow}', true),
  A('flow_run', 'flow', 'workspace', true, '运行工作流', '{id?, workflow?, params?, runId?, model?, environmentId?}'),
  A('flow_resume', 'flow', 'workspace', true, '恢复工作流', '{id?, runId, params?, model?, environmentId?}'),
  A('flow_debug', 'flow', 'workspace', true, '单节点调试（可能执行代码或产生用量）', '{id?, workflow?, nodeId, params?, runId?, model?, environmentId?}'),
  A('flow_human_resolve', 'flow', 'internal', true, '人工节点决定(仅用户)', '{runId, nodeId, nodePath?, value?}'),
  A('resource_list', 'flow', 'internal', false, '列出资源', '{runId?, kind?}', true),
  A('resource_read', 'flow', 'internal', false, '读取资源', '{id, maxBytes?}', true),
  A('resource_transfer', 'flow', 'workspace', true, '跨环境中转资源(授权)', '{id, environmentId, path, overwrite?}'),
  A('resource_release', 'flow', 'internal', true, '回收资源', '{id}'),
  A('task_list', 'flow', 'internal', false, '列出异步任务', '{owner?, status?}', true),
  A('task_get', 'flow', 'internal', false, '查看异步任务', '{id}', true),
  A('task_poll', 'flow', 'internal', false, '轮询异步任务（视频查询远端，其他类型返回本地状态）', '{id, preset?, config?}', true),
  A('task_reconcile', 'flow', 'internal', true, '对账不明任务（只查询远端，禁止自动重提）', '{id, preset?, config?}', true),
  A('task_cancel', 'flow', 'internal', true, '取消任务（仅远端确认后标记 cancelled）', '{id, preset?, config?}'),
  A('media_image', 'media', 'internal', true, '图片生成', '{prompt, n?, size?, preset?, config?}'),
  A('media_video', 'media', 'internal', true, '视频生成', '{prompt, duration?, ratio?, resolution?, preset?, config?}'),
  A('media_tts', 'media', 'internal', true, '语音合成', '{text, voice?, language?, speed?, format?, preset?, config?}'),
  A('media_asr', 'media', 'internal', true, '语音识别', '{audio, language?, timestamps?, preset?, config?}'),
  A('preset_save', 'media', 'internal', false, '保存服务预设（仅 credentialRef，不存明文凭据）', '{preset:MediaPreset}'),
  A('preset_list', 'media', 'internal', false, '列出服务预设', '{}', true),
  A('preset_test', 'media', 'internal', true, '测试服务预设（可能产生用量）', '{id, config?}'),
  A('preset_delete', 'media', 'internal', true, '删除服务预设', '{id}'),
  A('plugin_list', 'plugins', 'internal', false, '列出插件', '{}', true),
  A('plugin_inspect', 'plugins', 'internal', false, '查看插件', '{id}', true),
  A('plugin_install', 'plugins', 'internal', true, '安装插件(需审批)', '{source, approved?}'),
  A('plugin_enable', 'plugins', 'internal', false, '启用插件', '{id}'),
  A('plugin_disable', 'plugins', 'internal', false, '停用插件', '{id}'),
  A('plugin_rollback', 'plugins', 'internal', true, '回滚插件', '{id}'),
  A('plugin_uninstall', 'plugins', 'internal', true, '卸载插件', '{id, keepConfig?}'),
  A('plugin_index', 'plugins', 'internal', false, '在线索引(预留)', '{}', true),
  A('flow_publish', 'flow', 'internal', true, '发布工作流为可调用工具', '{id?, workflow?}'),
  A('flow_archive', 'flow', 'internal', false, '归档工作流（不出现在当前目录）', '{id}'),
  A('flow_unarchive', 'flow', 'internal', false, '恢复已归档工作流', '{id}'),
  A('flow_archive_list', 'flow', 'internal', false, '列出已归档工作流', '{}', true),
  A('flow_delete', 'flow', 'internal', true, '永久删除工作流并移入回收目录', '{id}'),
  A('runtime_discover', 'flow', 'internal', 'interpreter', '只读发现解释器/版本/锁哈希/缺失依赖（自定义解释器需审批）', '{environmentId?, language?, interpreter?, cwd?, envKey?, manifestHash?, lockHash?, installPolicy?}', true),
  A('runtime_prepare', 'flow', 'workspace', true, '审批后准备隔离运行环境（不安装依赖）', '{environmentId?, language, interpreter?, cwd?, envKey?, manifestHash?, lockHash?, installPolicy?, approved?}'),
  A('runtime_install', 'flow', 'workspace', true, '审批后按锁文件安装依赖（Node 忽略生命周期脚本）', '{environmentId?, language, interpreter?, cwd?, envKey?, manifestHash?, lockHash?, installPolicy?, timeoutMs?, approved?}'),
  A('runtime_cleanup', 'flow', 'workspace', true, '清理过期且无引用的 Wyrm 自有运行环境', '{environmentId?, envKey?, cacheKey?, ttlMs?, all?, approved?}'),
  A('runtime_scripts', 'flow', 'workspace', true, '单独审批后运行 Node 生命周期脚本', '{environmentId?, language?, envKey?, script, timeoutMs?, approved?}'),
  A('workspace_settings_get', 'config', 'internal', false, '读取工作区偏好', '{cwd?, environmentId?}', true),
  A('session_settings_get', 'config', 'internal', false, '读取会话偏好与生效权限', '{sessionId?}', true),
  A('list_artifacts', 'files', 'internal', false, '列出会话产物', '{}', true),
  // 搜索（Web 搜索/抓取设置；apiKey/auth 为凭据）
  A('search_settings', 'search', 'internal', 'credentials', '更新 Web 搜索/抓取设置（返回已脱敏视图）', '{search?:{provider, apiKey?, clearKey?, baseUrl?, auth?, custom?, ...}, fetch?:{...}}'),
  A('search_test', 'search', 'internal', 'credentials', '用草稿设置测试搜索/抓取（不落盘）', '{mode?:"search"|"fetch", query?, url?, search?, fetch?}'),
  // 计划（审批决定保留给用户：approve_plan/reject_plan 不对 Agent 开放）
  A('plan', 'plan', 'internal', false, '更新当前分支计划', '{steps:[{id?, title, status}], expectedRevision?}'),
  // 权限审批本身不对 Agent 开放（allow），防止自我授权。
  // 运行环境
  A('environment_list', 'environments', 'internal', false, '列出运行环境与 Host 平台信息', '{}', true),
  A('environment_save', 'environments', 'internal', true, '新建/更新运行环境（local/wsl/ssh）', '{id?, type, name, config:{host?, port?, user?, identityFile?, distro?}, defaultCwd?}'),
  A('environment_delete', 'environments', 'internal', true, '删除环境配置（会话保留，离线可看）', '{id}'),
  A('environment_test', 'environments', 'internal', false, '连接环境并握手测试', '{id}'),
  A('environment_reconnect', 'environments', 'internal', false, '重连环境', '{id}'),
  A('environment_redeploy', 'environments', 'internal', true, '强制重传 Bridge 并重连', '{id}'),
  A('environment_clear_bridge', 'environments', 'internal', true, '清除远端 Bridge 缓存', '{id}'),
  A('wsl_distros', 'environments', 'internal', false, '列出 Windows Host 的 WSL 发行版', '{}', true),
  A('session_environment', 'environments', 'internal', true, '切换会话运行环境（空闲、无 worktree）', '{environmentId, mode:"current"|"branch"|"new", cwd?}'),
  // 协作
  A('list_peers', 'collaboration', 'internal', false, '列出可联系的会话', '{}', true),
  A('send_message', 'collaboration', 'internal', false, '发送协作消息（requestReply 会唤醒对方，消耗额度）', '{to, text, requestReply?}'),
  A('mail_seen', 'collaboration', 'internal', false, '标记协作消息已读', '{peerId, through}'),
  // UI / 工作区索引
  A('ui_settings', 'ui', 'internal', false, '更新列表显示偏好', '{groupBy?, sortBy?, showTime?, showModel?, showBranch?, showStatus?, showArchived?, showEmpty?}'),
  A('section_create', 'ui', 'internal', false, '新建会话分区', '{name}'),
  A('section_update', 'ui', 'internal', false, '更新分区', '{id, name?, collapsed?, hidden?, order?}'),
  A('section_delete', 'ui', 'internal', false, '删除分区（会话回到未分区）', '{id}'),
  A('project_rename', 'ui', 'internal', false, '重命名工作区显示名', '{cwd, name, environmentId?}'),
  A('project_remove', 'ui', 'internal', false, '从列表移除工作区（不删文件）', '{cwd}'),
  A('project', 'ui', 'workspace', false, '登记工作文件夹', '{path, setDefault?, environmentId?}'),
  A('folder_list', 'ui', 'workspace', false, '浏览指定环境的目录树', '{path?, hidden?, query?, environmentId?}', true),
  // 运行控制（stop/cancel_queued/steer/compact/context_policy/rewind 会中断
  // 当前轮次，仅供 UI；context_usage 只读开放）
  A('context_usage', 'runtime', 'internal', false, '查看上下文用量统计', '{}', true),
]

export const MANAGEMENT_CATEGORIES = [
  { id: 'sessions', label: '会话', summary: '新建/搜索/整理/派生/导出会话，切换模型与工作目录' },
  { id: 'providers', label: '模型供应商', summary: '供应商与模型的增删改查、连通性测试（密钥永不回传）' },
  { id: 'config', label: '配置', summary: '工作台设置、权限策略、工作区偏好、备份与目录刷新' },
  { id: 'mcp', label: 'MCP', summary: '注册/注销/探测 MCP 服务' },
  { id: 'skills', label: 'Skills', summary: '技能的创建、读取与保存' },
  { id: 'hooks', label: 'Hooks', summary: '事件钩子绑定（pre_tool/post_tool/session_end）' },
  { id: 'extensions', label: '扩展', summary: '启用/停用扩展' },
  { id: 'workflows', label: '工作流', summary: '模板保存/搜索、执行/续跑与运行记录' },
  { id: 'git', label: 'Git', summary: '分支、变更查看与独立 worktree（会话所属环境）' },
  { id: 'terminal', label: '终端', summary: '会话终端的打开/输入/读取/关闭（会话所属环境）' },
  { id: 'files', label: '文件', summary: '工作区文件列表/预览/附件与产物' },
  { id: 'search', label: '搜索', summary: 'Web 搜索与抓取的服务设置和连通测试' },
  { id: 'plan', label: '计划', summary: '更新当前分支计划（批准/驳回保留给用户）' },
  { id: 'environments', label: '运行环境', summary: '本机/WSL/SSH 环境的管理、测试与会话环境切换' },
  { id: 'collaboration', label: '协作', summary: '会话间消息与收件箱' },
  { id: 'ui', label: 'UI 与工作区', summary: '列表偏好、分区、工作文件夹登记与浏览' },
  { id: 'runtime', label: '运行状态', summary: '上下文用量等只读运行信息' },
  { id: 'branches', label: '分支与成果', summary: '会话分支/独立Worktree/成果查看/冲突/整合' },
  { id: 'attachments', label: '聊天附件', summary: 'Host附件存储/读取/落地/生命周期' },
  { id: 'flow', label: 'Flow与能力', summary: '工作流/能力注册/资源/任务' },
  { id: 'media', label: '媒体服务', summary: '图片/视频/语音/预设' },
  { id: 'plugins', label: '插件', summary: '安装/启用/更新/回滚/卸载' },
]

const BY_NAME = new Map(MANAGEMENT_CATALOG.map((entry) => [entry.name, entry]))

// global 作用域动作里 p.id 不是会话 id 的例外（供应商/环境/扩展/分区）。
const NON_SESSION_ID = new Set([
  'provider_save', 'provider_delete', 'provider_models', 'provider_test', 'provider_refresh_capabilities',
  'attachment_add', 'attachment_list', 'attachment_read', 'attachment_remove', 'attachment_materialize',
  'environment_save', 'environment_delete', 'environment_test', 'environment_reconnect',
  'environment_redeploy', 'environment_clear_bridge', 'extension_toggle', 'section_update', 'section_delete',
  'capability_describe', 'capability_invoke', 'flow_run', 'flow_resume', 'flow_debug', 'flow_publish',
  'flow_versions', 'flow_version_get', 'flow_restore',
  'resource_read', 'resource_transfer', 'resource_release', 'task_get', 'task_poll', 'task_cancel',
  'preset_save', 'preset_test', 'preset_delete',
  'plugin_inspect', 'plugin_enable', 'plugin_disable', 'plugin_rollback', 'plugin_uninstall',
  'runtime_discover', 'runtime_prepare', 'runtime_install', 'runtime_cleanup', 'runtime_scripts',
])
// 其余 global 动作中，这些以会话为默认目标（省略 id 时绑定当前会话）。
const SESSION_DEFAULT_GLOBAL = new Set([
  'new', 'search_sessions', 'folder_list', 'git_branches', 'git_create_branch', 'workspace_settings',
  'create_and_prompt', 'create_and_run',
])

// Agent 永远不可经 wyrm_manage 调用的动作：审批/计划决定必须出自用户，运行控制
// 会中断发起调用的当前轮次。UI 的 POST /action 不受此限制。
export const MANAGEMENT_DENIED = new Set([
  'allow', 'approve_plan', 'reject_plan',
  'stop', 'cancel_queued', 'steer', 'compact', 'context_policy', 'rewind_preview', 'rewind',
  'pending_attachments',
  // UI 专用：派生工作流由界面入口触发，不开放给 Agent（避免自动扩大 Agent 能力）。
  'flow_derive',
  // UI 专用：受控位图读取（工作区相对路径/工具结果图片块/会话所属资源），不开放给 Agent。
  'session_image',
  // UI 专用：按 runId 精确停止 Flow 运行（画布停止按钮），不开放给 Agent（避免扩大运行控制能力）。
  'flow_cancel',
  // UI 专用：项目规则/有效配置的查看与授权（信任只能由用户显式确认，Agent 不得读取或自授）、插件只读预检。
  'project_policy_get', 'project_policy_set', 'plugin_preview',
  // UI 专用：项目记忆（用户数据区人工条目）的查看/写入/启停/删除，仅用户显式操作，不开放给 Agent。
  'project_memory_list', 'project_memory_save', 'project_memory_set_enabled', 'project_memory_delete',
  // UI 专用：命名检查点（列表/创建/改名/删除/只读预览/文件恢复），恢复由用户确认且绝不覆盖外部修改。
  'checkpoint_list', 'checkpoint_create', 'checkpoint_rename', 'checkpoint_delete', 'checkpoint_preview', 'checkpoint_restore',
  // UI 专用：手机远程分享（显式单会话、仅回环、桌面确认手机消息、配对码/令牌仅内存），不开放给 Agent。
  'remote_status', 'remote_start', 'remote_stop', 'remote_decide',
])
const APPROVAL_TOKEN_ACTIONS = new Set(['plugin_install', 'runtime_prepare', 'runtime_install', 'runtime_cleanup', 'runtime_scripts'])

// 权限策略字段：命中即敏感。Agent 不能通过改策略给自己提权。
const PERMISSION_KEYS = ['mode', 'write', 'shell', 'web', 'allow', 'deny', 'permissionMode']
const hasPermissionField = (obj) =>
  !!obj && typeof obj === 'object' && PERMISSION_KEYS.some((key) => Object.hasOwn(obj, key))
// 凭据字段：命中即敏感（写入新密钥/请求头，或用密钥向外测试）。
const CREDENTIAL_KEYS = ['key', 'apiKey', 'headers', 'auth', 'clearKey']
const hasCredentialField = (obj) =>
  !!obj && typeof obj === 'object' && CREDENTIAL_KEYS.some((key) => Object.hasOwn(obj, key) && obj[key] != null && obj[key] !== '')

const SESSION_CREATE = new Set(['create_and_prompt','create_and_run','new','fork','fork_at','create_branch_advanced','session_environment'])
export function isSensitive(entry, params = {}) {
  if (entry.sensitive === true) return true
  if (entry.sensitive === 'interpreter') return typeof params.interpreter === 'string' && !!params.interpreter.trim()
  if (SESSION_CREATE.has(entry.name) && (hasPermissionField(params) || hasPermissionField(params.preferences) || (params.permission && params.permission !== 'inherit'))) return true
  if (entry.sensitive === 'permission')
    return hasPermissionField(params) || hasPermissionField(params.patch)
  if (entry.sensitive === 'credentials')
    return hasCredentialField(params) || hasCredentialField(params.search) || hasCredentialField(params.fetch)
  return false
}

// ── 结构化 Schema（与后端实际读取字段一致，供 Agent 发现/校验）──
const MEDIA_PRESET_SCHEMA = Type.Object({
  id: Type.String(), kind: Type.Union([Type.Literal('image'), Type.Literal('video'), Type.Literal('tts'), Type.Literal('asr')]),
  provider: Type.Optional(Type.String()), protocol: Type.Optional(Type.String()), baseUrl: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()), credentialRef: Type.Optional(Type.String()), paramSchema: Type.Optional(Type.Object({})),
  defaults: Type.Optional(Type.Object({})), paths: Type.Optional(Type.Object({})), timeoutMs: Type.Optional(Type.Number()), costLimit: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
})
const AGENT_PRESET_SCHEMA = Type.Object({
  id: Type.Optional(Type.String({ maxLength: 64 })),
  name: Type.String({ minLength: 1, maxLength: 64 }),
  description: Type.Optional(Type.String({ maxLength: 280 })),
  model: Type.Optional(Type.String({ maxLength: 200 })),
  effort: Type.Optional(Type.Union(['', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((v) => Type.Literal(v)))),
  permission: Type.Optional(Type.Union(['inherit', 'read', 'ask', 'full'].map((v) => Type.Literal(v)))),
  systemPrompt: Type.String({ maxLength: 16000 }),
  outputFormat: Type.Optional(Type.String({ maxLength: 4000 })),
  enabled: Type.Optional(Type.Boolean()),
})
const SCHEMAS = {
  agent_preset_list: Type.Object({}),
  agent_preset_save: Type.Object({ preset: AGENT_PRESET_SCHEMA }),
  agent_preset_delete: Type.Object({ id: Type.String({ maxLength: 64 }) }),
  agent_preset_duplicate: Type.Object({ id: Type.String({ maxLength: 64 }) }),
  agent_preset_restore_builtin: Type.Object({}),
  git_changes: Type.Object({ scope: Type.Optional(Type.Union([Type.Literal('uncommitted'), Type.Literal('session'), Type.Literal('commit')])), commit: Type.Optional(Type.String()), file: Type.Optional(Type.String()), offset: Type.Optional(Type.Number()), listOnly: Type.Optional(Type.Boolean()), recent: Type.Optional(Type.Boolean()) }),
  create_branch_advanced: Type.Object({ mode: Type.Optional(Type.Union([Type.Literal('blank'), Type.Literal('full')])), title: Type.Optional(Type.String()), workspace: Type.Optional(Type.Object({ mode: Type.Union([Type.Literal('shared'), Type.Literal('worktree'), Type.Literal('existing-worktree'), Type.Literal('directory')]), base: Type.Optional(Type.String()), includeUncommitted: Type.Optional(Type.Boolean()), includeUntracked: Type.Optional(Type.Union([Type.Boolean(), Type.Array(Type.String())])), branchName: Type.Optional(Type.String()), path: Type.Optional(Type.String()) })), environmentId: Type.Optional(Type.String()), model: Type.Optional(Type.String()), thinkingLevel: Type.Optional(Type.String()), permission: Type.Optional(Type.String()), start: Type.Optional(Type.Boolean()), task: Type.Optional(Type.String()) }),
  branch_task_save: Type.Object({ sessionId: Type.String(), task: Type.String() }),
  branch_task_run: Type.Object({ sessionId: Type.String() }),
  branch_task_clear: Type.Object({ sessionId: Type.String() }),
  session_environment: Type.Object({ environmentId: Type.String(), mode: Type.Optional(Type.Union([Type.Literal('current'), Type.Literal('branch'), Type.Literal('new')])), cwd: Type.Optional(Type.String()) }),
  attachment_add: Type.Object({ name: Type.String(), mimeType: Type.String(), data: Type.String(), source: Type.Optional(Type.String()), originalPath: Type.Optional(Type.String()), environmentId: Type.Optional(Type.String()) }),
  wait_branch: Type.Object({ sessionIds: Type.Array(Type.String()), mode: Type.Optional(Type.Union([Type.Literal('all'), Type.Literal('any')])), timeoutMs: Type.Optional(Type.Number()) }),
  settings_update: Type.Object({ mode: Type.Optional(Type.String()), write: Type.Optional(Type.Boolean()), shell: Type.Optional(Type.Boolean()), web: Type.Optional(Type.Boolean()), concurrency: Type.Optional(Type.Number()), maxDepth: Type.Optional(Type.Number()), defaultModel: Type.Optional(Type.String()), modelDefaults: Type.Optional(Type.Object({ chat: Type.Optional(Type.String()), flow: Type.Optional(Type.String()), title: Type.Optional(Type.String()), summary: Type.Optional(Type.String()), image: Type.Optional(Type.String()), video: Type.Optional(Type.String()), tts: Type.Optional(Type.String()), asr: Type.Optional(Type.String()) })), defaultThinking: Type.Optional(Type.String()), outputStyle: Type.Optional(Type.String()), retry: Type.Optional(Type.Number()) }),
  session_settings: Type.Object({ patch: Type.Object({ thinkingLevel: Type.Optional(Type.String()), outputStyle: Type.Optional(Type.String()), permissionMode: Type.Optional(Type.String()), write: Type.Optional(Type.Boolean()), shell: Type.Optional(Type.Boolean()), web: Type.Optional(Type.Boolean()) }) }),
  provider_save: Type.Object({ id: Type.String(), create: Type.Optional(Type.Boolean()), name: Type.Optional(Type.String()), baseUrl: Type.String(), api: Type.Optional(Type.String()), key: Type.Optional(Type.String()), clearKey: Type.Optional(Type.Boolean()), models: Type.Optional(Type.Array(Type.Object({ id: Type.String() }))) }),
  environment_save: Type.Object({ id: Type.Optional(Type.String()), type: Type.String(), name: Type.String(), config: Type.Optional(Type.Object({})), defaultCwd: Type.Optional(Type.String()) }),
  upload_file: Type.Object({ relativePath: Type.String(), data: Type.String(), overwrite: Type.Optional(Type.Boolean()) }),
  apply_branch: Type.Object({ sessionId: Type.String(), targetSessionId: Type.Optional(Type.String()), overwrite: Type.Optional(Type.Boolean()) }),
  create_and_prompt: Type.Object({ cwd: Type.String(), text: Type.String(), attachments: Type.Optional(Type.Array(Type.String())), environmentId: Type.Optional(Type.String()), model: Type.Optional(Type.String()), preferences: Type.Optional(Type.Object({})) }),
  prompt: Type.Object({ text: Type.String(), attachments: Type.Optional(Type.Array(Type.String())) }),
  model_restore_auto: Type.Object({ providerId: Type.String(), modelId: Type.String(), fields: Type.Optional(Type.Union([Type.Literal('all'), Type.Array(Type.String())])) }),
  mcp: Type.Object({ name: Type.String(), transport: Type.Union([Type.Literal('stdio'), Type.Literal('http')]), command: Type.Optional(Type.String()), args: Type.Optional(Type.Array(Type.String())), url: Type.Optional(Type.String()), exposure: Type.Optional(Type.String()), update: Type.Optional(Type.Boolean()), enabled: Type.Optional(Type.Boolean()) }),
  mcp_inspect: Type.Object({ name: Type.String() }),
  mcp_set_enabled: Type.Object({ name: Type.String(), enabled: Type.Boolean() }),
  run: Type.Object({ workflow: Type.String(), params: Type.Optional(Type.Object({})), filter: Type.Optional(Type.String()), background: Type.Optional(Type.Boolean()) }),
  stop_branch: Type.Object({ sessionId: Type.String() }),
  inspect_branch: Type.Object({ sessionId: Type.String() }),
  list_branches: Type.Object({}),
  git_create_branch: Type.Object({ cwd: Type.Optional(Type.String()), name: Type.String(), environmentId: Type.Optional(Type.String()) }),
  git_checkout: Type.Object({ name: Type.String() }),
  create_worktree: Type.Object({ branch: Type.Optional(Type.String()) }),
  cleanup_worktree: Type.Object({ expectedPath: Type.Optional(Type.String()) }),
  transfer_file: Type.Object({ fromEnvironmentId: Type.String(), fromPath: Type.String(), toEnvironmentId: Type.String(), toPath: Type.String(), overwrite: Type.Optional(Type.Boolean()) }),
  attachment_read: Type.Object({ id: Type.String(), maxBytes: Type.Optional(Type.Number()) }),
  attachment_remove: Type.Object({ id: Type.String() }),
  attachment_materialize: Type.Object({ id: Type.String(), environmentId: Type.Optional(Type.String()), path: Type.String() }),
  attachment_list: Type.Object({ ids: Type.Optional(Type.Array(Type.String())) }),
  pin: Type.Object({ value: Type.Boolean() }),
  archive: Type.Object({ value: Type.Boolean() }),
  rename: Type.Object({ title: Type.String() }),
  model: Type.Object({ key: Type.String() }),
  move_session: Type.Object({ sectionId: Type.Union([Type.String(), Type.Null()]) }),
  trash_session: Type.Object({}),
  delete_session: Type.Object({ permanent: Type.Literal(true), branchHandling: Type.Optional(Type.String()) }),
  purge_session: Type.Object({ permanent: Type.Optional(Type.Boolean()), branchHandling: Type.Optional(Type.String()) }),
  restore_session: Type.Object({}),
  clear_session: Type.Object({}),
  fork: Type.Object({ mode: Type.Union([Type.Literal('blank'), Type.Literal('full')]), title: Type.Optional(Type.String()) }),
  fork_at: Type.Object({ messageId: Type.String(), position: Type.Literal('after') }),
  edit_message: Type.Object({ messageId: Type.String(), text: Type.String(), attachments: Type.Optional(Type.Array(Type.String())) }),
  new: Type.Object({ cwd: Type.String(), environmentId: Type.Optional(Type.String()), model: Type.Optional(Type.String()), preferences: Type.Optional(Type.Object({})), independent: Type.Optional(Type.Boolean()), branch: Type.Optional(Type.String()) }),
  create_and_run: Type.Object({ cwd: Type.String(), workflow: Type.String(), environmentId: Type.Optional(Type.String()), params: Type.Optional(Type.Object({})) }),
  resume: Type.Object({ run: Type.String() }),
  skill: Type.Object({ name: Type.String(), body: Type.String() }),
  skill_delete: Type.Object({ name: Type.String() }),
  save_skill: Type.Object({ name: Type.String(), body: Type.String(), expectedVersion: Type.Optional(Type.Number()) }),
  read_skill: Type.Object({ name: Type.String() }),
  hooks: Type.Object({ config: Type.String() }),
  read_hooks: Type.Object({}),
  extension_toggle: Type.Object({ id: Type.String(), enabled: Type.Boolean() }),
  mcp_delete: Type.Object({ name: Type.String() }),
  test_mcp: Type.Object({ name: Type.String() }),
  workflow: Type.Object({ data: Type.Object({ name: Type.String(), nodes: Type.Array(Type.Object({})), edges: Type.Optional(Type.Array(Type.Object({}))) }) }),
  search: Type.Object({ query: Type.String() }),
  history: Type.Object({ run: Type.String() }),
  search_sessions: Type.Object({ query: Type.String(), includeArchived: Type.Optional(Type.Boolean()), cwd: Type.Optional(Type.String()), environmentId: Type.Optional(Type.String()), limit: Type.Optional(Type.Number()) }),
  export_session: Type.Object({ format: Type.Optional(Type.String()), includeTools: Type.Optional(Type.Boolean()) }),
  ui_settings: Type.Object({ groupBy: Type.Optional(Type.String()), sortBy: Type.Optional(Type.String()), showTime: Type.Optional(Type.Boolean()), showModel: Type.Optional(Type.Boolean()), showBranch: Type.Optional(Type.Boolean()) }),
  section_create: Type.Object({ name: Type.String() }),
  section_update: Type.Object({ id: Type.String(), name: Type.Optional(Type.String()), collapsed: Type.Optional(Type.Boolean()), hidden: Type.Optional(Type.Boolean()) }),
  section_delete: Type.Object({ id: Type.String() }),
  project: Type.Object({ path: Type.String(), setDefault: Type.Optional(Type.Boolean()), environmentId: Type.Optional(Type.String()) }),
  project_rename: Type.Object({ cwd: Type.String(), name: Type.String(), environmentId: Type.Optional(Type.String()) }),
  project_remove: Type.Object({ cwd: Type.String(), environmentId: Type.Optional(Type.String()) }),
  folder_list: Type.Object({ path: Type.Optional(Type.String()), hidden: Type.Optional(Type.Boolean()), query: Type.Optional(Type.String()), environmentId: Type.Optional(Type.String()) }),
  workspace_settings: Type.Object({ cwd: Type.String(), patch: Type.Object({}), environmentId: Type.Optional(Type.String()) }),
  environment_delete: Type.Object({ id: Type.String() }),
  environment_test: Type.Object({ id: Type.String() }),
  environment_reconnect: Type.Object({ id: Type.String() }),
  environment_redeploy: Type.Object({ id: Type.String() }),
  environment_clear_bridge: Type.Object({ id: Type.String() }),
  send_message: Type.Object({ to: Type.String(), text: Type.String(), requestReply: Type.Optional(Type.Boolean()) }),
  list_peers: Type.Object({}),
  mail_seen: Type.Object({ peerId: Type.String(), through: Type.Optional(Type.Number()) }),
  start_child: Type.Object({ task: Type.String(), name: Type.Optional(Type.String()), permission: Type.Optional(Type.String()), presetId: Type.Optional(Type.String({ maxLength: 64 })) }),
  plan: Type.Object({ steps: Type.Array(Type.Object({ id: Type.Optional(Type.String()), title: Type.String(), status: Type.String() })), expectedRevision: Type.Optional(Type.Number()) }),
  context_usage: Type.Object({}),
  backup_config: Type.Object({}),
  refresh: Type.Object({ section: Type.Optional(Type.String()) }),
  research_tools: Type.Object({ tools: Type.Array(Type.String()) }),
  search_settings: Type.Object({ search: Type.Optional(Type.Object({})), fetch: Type.Optional(Type.Object({})) }),
  search_test: Type.Object({ mode: Type.Optional(Type.String()), query: Type.Optional(Type.String()), url: Type.Optional(Type.String()) }),
  provider_list: Type.Object({}),
  provider_delete: Type.Object({ id: Type.String() }),
  provider_models: Type.Object({ id: Type.Optional(Type.String()), baseUrl: Type.Optional(Type.String()), api: Type.Optional(Type.String()) }),
  provider_test: Type.Object({ id: Type.Optional(Type.String()), baseUrl: Type.Optional(Type.String()), api: Type.Optional(Type.String()), model: Type.Optional(Type.String()) }),
  provider_refresh_capabilities: Type.Object({ id: Type.String() }),
  configure: Type.Object({ url: Type.String(), key: Type.String(), model: Type.String() }),
  settings: Type.Object({ mode: Type.String(), write: Type.Boolean(), shell: Type.Boolean(), web: Type.Boolean() }),
  wsl_distros: Type.Object({}),
  environment_list: Type.Object({}),
  session_settings_get: Type.Object({ sessionId: Type.Optional(Type.String()) }),
  workspace_settings_get: Type.Object({ cwd: Type.Optional(Type.String()), environmentId: Type.Optional(Type.String()) }),
  settings_get: Type.Object({}),
  app_update_check: Type.Object({}),
  mark_read: Type.Object({ throughRevision: Type.Number() }),
  child_log: Type.Object({ child: Type.String() }),
  reorder_sessions: Type.Object({ ids: Type.Array(Type.String()) }),
  empty_trash: Type.Object({ permanent: Type.Literal(true) }),
  list_files: Type.Object({ relativePath: Type.Optional(Type.String()), cursor: Type.Optional(Type.String()) }),
  preview_file: Type.Object({ relativePath: Type.String(), offset: Type.Optional(Type.Number()) }),
  attach_file: Type.Object({ relativePath: Type.String() }),
  download_file: Type.Object({ relativePath: Type.String(), environmentId: Type.Optional(Type.String()) }),
  list_artifacts: Type.Object({}),
  terminal_open: Type.Object({ expectedCwd: Type.Optional(Type.String()) }),
  terminal_input: Type.Object({ terminalId: Type.String(), data: Type.String(), expectedCwd: Type.Optional(Type.String()) }),
  terminal_resize: Type.Object({ terminalId: Type.String(), cols: Type.Number(), rows: Type.Number() }),
  terminal_close: Type.Object({ terminalId: Type.String() }),
  terminal_read: Type.Object({ terminalId: Type.String(), lines: Type.Optional(Type.Number()) }),
  terminal_list: Type.Object({}),
  git_branches: Type.Object({ cwd: Type.Optional(Type.String()), environmentId: Type.Optional(Type.String()) }),
  capability_invoke: Type.Object({ id: Type.String(), params: Type.Optional(Type.Object({})) }),
  capability_search: Type.Object({ query: Type.Optional(Type.String()) }),
  capability_describe: Type.Object({ id: Type.String() }),
  flow_run_list: Type.Object({}),
  flow_run_get: Type.Object({ runId: Type.String() }),
  flow_versions: Type.Object({ id: Type.String() }),
  flow_version_get: Type.Object({ id: Type.String(), version: Type.Number() }),
  flow_restore: Type.Object({ id: Type.String(), version: Type.Number() }),
  flow_save: Type.Object({ workflow: Type.Object({ id: Type.String(), name: Type.String(), nodes: Type.Array(Type.Object({})), edges: Type.Optional(Type.Array(Type.Object({}))) }) }),
  flow_run: Type.Object({ id: Type.Optional(Type.String()), workflow: Type.Optional(Type.Object({})), params: Type.Optional(Type.Object({})), runId: Type.Optional(Type.String()), model: Type.Optional(Type.String()), environmentId: Type.Optional(Type.String()), cwd: Type.Optional(Type.String()) }),
  flow_resume: Type.Object({ id: Type.Optional(Type.String()), runId: Type.String(), params: Type.Optional(Type.Object({})), model: Type.Optional(Type.String()), environmentId: Type.Optional(Type.String()), cwd: Type.Optional(Type.String()) }),
  flow_debug: Type.Object({ id: Type.Optional(Type.String()), workflow: Type.Optional(Type.Object({})), nodeId: Type.String(), params: Type.Optional(Type.Object({})), runId: Type.Optional(Type.String()), model: Type.Optional(Type.String()), environmentId: Type.Optional(Type.String()), cwd: Type.Optional(Type.String()) }),
  flow_human_resolve: Type.Object({ runId: Type.String(), nodeId: Type.String(), nodePath: Type.Optional(Type.String()), value: Type.Optional(Type.Object({})) }),
  resource_transfer: Type.Object({ id: Type.String(), environmentId: Type.String(), path: Type.String(), overwrite: Type.Optional(Type.Boolean()) }),
  resource_read: Type.Object({ id: Type.String(), maxBytes: Type.Optional(Type.Number()) }),
  resource_release: Type.Object({ id: Type.String() }),
  task_reconcile: Type.Object({ id: Type.String(), preset: Type.Optional(Type.String()), config: Type.Optional(Type.Object({})) }),
  task_cancel: Type.Object({ id: Type.String(), preset: Type.Optional(Type.String()), config: Type.Optional(Type.Object({})) }),
  task_get: Type.Object({ id: Type.String() }),
  task_poll: Type.Object({ id: Type.String(), preset: Type.Optional(Type.String()), config: Type.Optional(Type.Object({})) }),
  media_image: Type.Object({ prompt: Type.String(), n: Type.Optional(Type.Number()), size: Type.Optional(Type.String()), preset: Type.Optional(Type.String()), config: Type.Optional(Type.Object({})) }),
  media_video: Type.Object({ prompt: Type.String(), duration: Type.Optional(Type.Number()), ratio: Type.Optional(Type.String()), resolution: Type.Optional(Type.String()), preset: Type.Optional(Type.String()), config: Type.Optional(Type.Object({})) }),
  media_tts: Type.Object({ text: Type.String(), voice: Type.Optional(Type.String()), language: Type.Optional(Type.String()), speed: Type.Optional(Type.Number()), format: Type.Optional(Type.String()), preset: Type.Optional(Type.String()), config: Type.Optional(Type.Object({})) }),
  media_asr: Type.Object({ audio: Type.String(), language: Type.Optional(Type.String()), timestamps: Type.Optional(Type.Boolean()), preset: Type.Optional(Type.String()), config: Type.Optional(Type.Object({})) }),
  preset_save: Type.Object({ preset: MEDIA_PRESET_SCHEMA }),
  preset_test: Type.Object({ id: Type.String(), config: Type.Optional(Type.Object({})) }),
  preset_delete: Type.Object({ id: Type.String() }),
  plugin_install: Type.Object({ source: Type.Object({ type: Type.String() }), approved: Type.Optional(Type.Boolean()) }),
  plugin_enable: Type.Object({ id: Type.String() }),
  plugin_disable: Type.Object({ id: Type.String() }),
  plugin_rollback: Type.Object({ id: Type.String() }),
  plugin_uninstall: Type.Object({ id: Type.String(), keepConfig: Type.Optional(Type.Boolean()) }),
  flow_publish: Type.Object({ id: Type.Optional(Type.String()), workflow: Type.Optional(Type.Object({})) }),
  flow_archive: Type.Object({ id: Type.String() }),
  flow_unarchive: Type.Object({ id: Type.String() }),
  flow_archive_list: Type.Object({}),
  flow_delete: Type.Object({ id: Type.String() }),
  runtime_discover: Type.Object({ environmentId: Type.Optional(Type.String()), language: Type.Optional(Type.Union([Type.Literal('python'), Type.Literal('javascript'), Type.Literal('shell')])), interpreter: Type.Optional(Type.String()), cwd: Type.Optional(Type.String()), envKey: Type.Optional(Type.String()), manifestHash: Type.Optional(Type.String()), lockHash: Type.Optional(Type.String()), installPolicy: Type.Optional(Type.Union([Type.Literal('detect-only'), Type.Literal('manual')])) }),
  runtime_prepare: Type.Object({ environmentId: Type.Optional(Type.String()), language: Type.Union([Type.Literal('python'), Type.Literal('javascript'), Type.Literal('shell')]), interpreter: Type.Optional(Type.String()), cwd: Type.Optional(Type.String()), envKey: Type.Optional(Type.String()), manifestHash: Type.Optional(Type.String()), lockHash: Type.Optional(Type.String()), installPolicy: Type.Optional(Type.Union([Type.Literal('detect-only'), Type.Literal('manual')])), approved: Type.Optional(Type.Boolean()) }),
  runtime_install: Type.Object({ environmentId: Type.Optional(Type.String()), language: Type.Union([Type.Literal('python'), Type.Literal('javascript'), Type.Literal('shell')]), interpreter: Type.Optional(Type.String()), cwd: Type.Optional(Type.String()), envKey: Type.Optional(Type.String()), manifestHash: Type.Optional(Type.String()), lockHash: Type.Optional(Type.String()), installPolicy: Type.Optional(Type.Union([Type.Literal('detect-only'), Type.Literal('manual')])), timeoutMs: Type.Optional(Type.Number()), approved: Type.Optional(Type.Boolean()) }),
  runtime_cleanup: Type.Object({ environmentId: Type.Optional(Type.String()), envKey: Type.Optional(Type.String()), cacheKey: Type.Optional(Type.String()), ttlMs: Type.Optional(Type.Number()), all: Type.Optional(Type.Boolean()), approved: Type.Optional(Type.Boolean()) }),
  runtime_scripts: Type.Object({ environmentId: Type.Optional(Type.String()), language: Type.Optional(Type.Union([Type.Literal('python'), Type.Literal('javascript'), Type.Literal('shell')])), envKey: Type.Optional(Type.String()), script: Type.String(), timeoutMs: Type.Optional(Type.Number()), approved: Type.Optional(Type.Boolean()) }),
}
export function actionSchema(name) { return SCHEMAS[name] || null }

// ── 脱敏 ────────────────────────────────────────────────────────────────────
// provider_list/searchSettingsView 已脱敏；此处再兜底一层，任何动作的返回值都
// 不得携带完整凭据（备份、供应商草稿、搜索配置等）。
const SECRET_KEY = /^(apikey|authorization|password|passwd|secret|token|credential|accesstoken|refreshtoken|privatekey|clientsecret)$/i
// 遮蔽凭据键，但保留 hasKey/headerNames/keyId 等元数据键。
const isSecretKey = (key) => {
  if (/^(has|clear)/i.test(key) || /(names|ids?)$/i.test(key)) return false
  return SECRET_KEY.test(key) || /key$/i.test(key) || /^(x-)?(api|auth|access|secret|session|bearer)/i.test(key)
}
// 长随机串（sk-…、Bearer …、JWT、高熵 token）即使键名不典型也遮蔽。
const looksLikeSecret = (value) =>
  typeof value === 'string' && value.length >= 20 &&
  (/^(sk-|Bearer\s|ghp_|github_pat_|xox[bap]-|eyJ[A-Za-z0-9_-]{10,})/.test(value) ||
    (/^[A-Za-z0-9+/_=-]{20,}$/.test(value) && /[0-9]/.test(value) && /[a-z]/i.test(value) && !/[\/\\ :]/.test(value) && !/^[a-f0-9-]{36}$/i.test(value)))

export function sanitizeResult(value, depth = 0) {
  if (depth > 12) return '[已截断]'
  if (typeof value === 'string') return looksLikeSecret(value) ? '[已脱敏]' : value
  if (Array.isArray(value)) return value.map((item) => sanitizeResult(item, depth + 1))
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    if (key === 'headers' && item && typeof item === 'object' && !Array.isArray(item)) {
      out.headerNames = Object.keys(item)
      continue
    }
    if (isSecretKey(key)) {
      if (typeof item === 'boolean') out[key] = item
      else if (item != null && item !== '') out[key === 'apiKey' ? 'hasKey' : key] = true
      continue
    }
    out[key] = sanitizeResult(item, depth + 1)
  }
  return out
}

// ── 生效条件 ────────────────────────────────────────────────────────────────
const NEXT_TURN = new Set([
  'settings', 'settings_update', 'session_settings', 'workspace_settings', 'hooks', 'research_tools', 'context_policy',
])
const NEXT_OPEN = new Set(['mcp', 'mcp_delete', 'mcp_set_enabled', 'extension_toggle', 'skill', 'skill_delete', 'save_skill', 'refresh', 'flow_archive', 'flow_unarchive', 'flow_delete'])
export function effectiveNote(name, params = {}) {
  if (NEXT_TURN.has(name)) return '权限/偏好类变更从下一轮对话开始生效，当前轮次沿用打开会话时的策略。'
  if (NEXT_OPEN.has(name)) return '目录已刷新；MCP/扩展/技能的工具装载在会话下一次打开（下一轮）时生效。'
  if (name === 'provider_save' || name === 'provider_delete' || name === 'provider_refresh_capabilities' || name === 'configure')
    return '模型列表已即时刷新；已失效的会话模型需重新选择。'
  if (name === 'environment_save') return '配置已保存；连接参数变更在下次连接/重连时生效。'
  if (name === 'environment_delete') return '仅删除环境配置，历史会话保留（离线可看）。'
  if (name === 'session_environment') return '当前轮次仍在原环境运行；切换后的会话从下一轮使用新环境。'
  if (name === 'search_settings') return '搜索设置已保存，下一次搜索/抓取即生效。'
  if (name === 'prompt' || name === 'start_child' || name === 'run' || name === 'resume' || name === 'create_and_prompt' || name === 'create_and_run')
    return '已提交异步执行，进度经会话事件/界面呈现；不要为查看结果重复提交。'
  return '已即时生效。'
}

// ── 服务 ────────────────────────────────────────────────────────────────────
// invoke 即 http.mjs 的 action()（同一入口）；listSessions 供审批展示目标会话。
export function createManagementService({ invoke, listSessions }) {
  check(typeof invoke === 'function', 'management 需要 invoke')
  const categories = () =>
    MANAGEMENT_CATEGORIES.map((c) => ({
      ...c,
      actions: MANAGEMENT_CATALOG.filter((entry) => entry.category === c.id).length,
    }))
  const describe = (category) => {
    const meta = MANAGEMENT_CATEGORIES.find((c) => c.id === category)
    check(meta, '未知类别，请先不带参数调用 wyrm_manage 查看类别列表')
    return {
      category: meta.id,
      label: meta.label,
      summary: meta.summary,
      actions: MANAGEMENT_CATALOG.filter((entry) => entry.category === category).map((entry) => ({
        name: entry.name,
        scope: entry.scope,
        readonly: entry.readonly,
        sensitive: entry.sensitive === true ? true : entry.sensitive ? 'conditional' : false,
        summary: entry.summary,
        params: entry.params,
        inputSchema: SCHEMAS[entry.name] || null,
      })),
    }
  }
  // ctx: {sessionId?, ask?, signal?, environmentName?, environmentId?}
  // 敏感动作在 invoke 之前经会话 ask() 审批；拒绝/超时/中止一律不执行。
  const call = async (name, params = {}, ctx = {}) => {
    check(typeof name === 'string' && name, '请提供动作名')
    check(!MANAGEMENT_DENIED.has(name), '该操作仅限用户在界面执行：' + name)
    const entry = BY_NAME.get(name)
    check(entry, '未知管理动作：' + name + '（先按类别查看动作列表）')
    check(params == null || (typeof params === 'object' && !Array.isArray(params)), 'params 必须是对象')
    const p = { ...(params || {}) }
    // 绑定发起调用的会话：workspace 动作强制；GLOBAL 中的会话类动作（git_changes/
    // list_files/preview_file/attach_file 等以会话为操作对象）同样强制，防止借
    // params.id 操作其他会话。NON_SESSION_ID 的 id 是供应商/环境/扩展/分区 ID。
    if (ctx.sessionId && !NON_SESSION_ID.has(name) && !SESSION_DEFAULT_GLOBAL.has(name)) p.id = ctx.sessionId
    else if (ctx.sessionId && SESSION_DEFAULT_GLOBAL.has(name) && p.id == null) p.id = ctx.sessionId
    if (p.id != null && !NON_SESSION_ID.has(name) && typeof listSessions === 'function')
      check(listSessions().some((s) => s.id === p.id), '会话不存在')
    // 跨入口权限一致性：Agent 经管理入口创建/派生会话时，权限不得宽于发起会话。
    if (ctx.sessionId && SESSION_CREATE.has(name) && typeof listSessions === 'function') {
      const caller = listSessions().find((x) => x.id === ctx.sessionId)
      const callerMode = caller?.preferences?.permissionMode || 'ask'
      if (p.preferences && typeof p.preferences === 'object') {
        if (p.preferences.permissionMode) p.preferences.permissionMode = clampPermission(callerMode, p.preferences.permissionMode)
        if (callerMode !== 'full') { delete p.preferences.allow; delete p.preferences.deny; delete p.preferences.write; delete p.preferences.shell; delete p.preferences.web }
      }
      if (p.permission && p.permission !== 'inherit') p.permission = clampPermission(callerMode, p.permission)
    }
    if (isSensitive(entry, p)) {
      check(typeof ctx.ask === 'function', '敏感操作需要用户审批，当前上下文不可审批')
      const target = p.id
        ? (typeof listSessions === 'function' ? listSessions().find((s) => s.id === p.id) : null)
        : null
      const view = {
        toolName: 'wyrm_manage · ' + entry.category + '/' + name,
        input: {
          environment: ctx.environmentName || '本机',
          environmentId: ctx.environmentId || 'local',
          target: target ? target.title + '（' + target.cwd + '）' : p.cwd || p.path || p.name || p.id || 'Wyrm 工作台',
          summary: entry.summary,
          params: sanitizeResult(p),
        },
      }
      const allowed = await ctx.ask(view, ctx.signal)
      check(allowed === true && !ctx.signal?.aborted, '用户未批准该管理操作')
      if (APPROVAL_TOKEN_ACTIONS.has(name)) p.approved = true
    }
    const result = await invoke({ ...p, action: name, ...(ctx.sessionId ? { callerSessionId: ctx.sessionId } : {}) })
    return {
      action: name,
      category: entry.category,
      result: sanitizeResult(result === undefined ? { ok: true } : result),
      effective: effectiveNote(name, p),
    }
  }
  return { categories, describe, call, catalog: MANAGEMENT_CATALOG, denied: MANAGEMENT_DENIED, isSensitive }
}

// ── wyrm_manage 工具 ────────────────────────────────────────────────────────
// 发现模式（无 action）免审批；有 action 时敏感操作在 service.call 内审批。
// 工具级 risk 恒为 false（permissions.mjs），避免 full 模式下敏感调用绕过审批；
// read/plan 模式下 risk 直接拒绝，工具不会注册给只读会话。
export function createWyrmManageTool({ service, sessionId, ask, signal, environmentName, environmentId }) {
  const answer = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], details: {} })
  return {
    name: 'wyrm_manage',
    label: 'Wyrm 管理',
    executionMode: 'sequential',
    description:
      'Wyrm 统一管理 API（与界面同一入口）。不带 action 时为发现模式：无 category 返回类别列表；带 category 返回该类别的动作清单与参数提示。' +
      '带 action 时执行管理动作，params 按动作提示传参；会话作用域动作自动绑定当前会话。' +
      '敏感操作（供应商/凭据、权限策略、环境增删、MCP/Hooks/扩展/技能变更、删除/清空会话、Git 写操作、终端输入等）会先弹出用户审批，拒绝则不执行。' +
      '密钥永不回传（provider_list 只有 hasKey/headerNames）。审批、计划批准/驳回、停止/回退等运行控制仅限用户在界面操作。',
    promptSnippet: 'wyrm_manage：发现并调用 Wyrm 管理动作（会话/供应商/配置/MCP/技能/工作流/环境等），敏感操作需用户审批。',
    parameters: Type.Object({
      category: Type.Optional(Type.String({ description: '类别 ID，如 sessions/providers/config/environments' })),
      action: Type.Optional(Type.String({ description: '动作名，如 provider_list/settings_update/environment_save' })),
      params: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: '动作参数对象，见类别清单中的 params 提示' })),
    }),
    async execute(_id, p, sig) {
      const stop = sig || signal
      if (!p.action) {
        return answer(p.category ? service.describe(p.category) : { categories: service.categories(), usage: '再带 category 查看动作清单；带 action+params 执行。' })
      }
      return answer(await service.call(p.action, p.params || {}, {
        sessionId, ask, signal: stop, environmentName, environmentId,
      }))
    },
  }
}