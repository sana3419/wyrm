// ── 高级创建会话分支对话框 ────────────────────────────────────────────────
// 后端 create_branch_advanced 已就绪。本文件在 app.js 之前加载，函数只在
// 运行期被调用，可安全引用 app.js 全局（api/show/modal/esc/icon/btn/ib…）。
// 快捷创建（空白/继承）保留在 branchChoices；本对话框覆盖全部高级选项。
const branchPermRank = { read: 0, ask: 1, plan: 2, full: 3 }
function branchAdvancedDialog(sessionId) {
  const source = targetSession(sessionId)
  if (source.parent) return toast('分支会话不能再派生分支，请在主会话操作')
  const envId = envIdOf(source)
  const parentMode = source.preferences?.permissionMode || data.config.mode
  const isGit = !!gitInfo.current || !!source.worktree || gitInfo.local?.length > 0
  // 每个字段用 id 与 <label for> 关联，键盘/读屏可读出字段名；name 仍为提交键。
  const fid = (name) => 'branch-f-' + name
  const sel = (name, options, attrs = '') =>
    '<select name="' + name + '" id="' + fid(name) + '"' + attrs + '>' +
    options.map(([v, t]) => '<option value="' + esc(v) + '">' + esc(t) + '</option>').join('') + '</select>'
  const label = (t, name) => '<label' + (name ? ' for="' + fid(name) + '"' : '') + '>' + esc(t) + '</label>'
  const effortLevels = data.models.find((m) => m.key === source.model)?.efforts || []
  const worktrees = data.sessions.filter((x) => !x.deletedAt && x.worktree?.path && envIdOf(x) === envId)
    .map((x) => x.worktree.path).filter((p, i, arr) => arr.indexOf(p) === i)
  const envs = (data.environments || []).filter((e) => e.id !== envId)
  const userTurns = (source.messages || []).filter((m) => m.role === 'user' && !m.steering)
  const turnLabel = (m, i) => {
    const text = String(m.text || '').replace(/\s+/g, ' ').trim()
    const cut = text.length > 42 ? text.slice(0, 42) + '…' : text
    return '第 ' + (i + 1) + ' 轮' + (cut ? ' · ' + cut : '')
  }

  const contextBlock =
    '<div class="branch-block"><h4>' + icon('messages-square') + '对话上下文</h4>' +
    sel('context', [['full', '继承完整对话'], ['blank', '空白开始'], ...(userTurns.length ? [['from', '从指定消息之后']] : [])]) +
    '<div data-branch-when="context:from" hidden>' +
    label('分支起点', 'fromMessage') +
    sel('fromMessage', userTurns.map((m, i) => [m.id, turnLabel(m, i)])) +
    '<p class="hint">保留该轮及之前的记录。此模式暂不支持 Worktree 隔离与跨环境。</p></div></div>'

  const workspaceBlock =
    '<div class="branch-block"><h4>' + icon('folder-git-2') + '工作目录</h4>' +
    sel('workspace', [
      ['shared', '共享当前目录' + (data.busy.includes(sessionId) ? '（有 Agent 运行中）' : '')],
      ...(isGit ? [['worktree', '独立 Worktree（推荐）'], ...(worktrees.length ? [['existing-worktree', '使用已有 Worktree']] : [])] : []),
      ['directory', '其他目录…'],
    ]) +
    '<p class="hint" data-branch-when="workspace:shared">与当前会话共用同一目录；两边同时写入可能互相覆盖。</p>' +
    (isGit ? '' : '<p class="hint">当前目录不是 Git 仓库，无法使用 Worktree 隔离；可用「其他目录」分开工作。</p>') +
    '<div data-branch-when="workspace:existing-worktree" hidden>' +
    label('已有 Worktree', 'worktreePath') +
    sel('worktreePath', worktrees.map((p) => [p, p])) + '</div>' +
    '<div data-branch-when="workspace:directory" hidden>' +
    label('目标目录', 'dirPath') +
    '<input name="dirPath" id="' + fid('dirPath') + '" maxlength="1024" placeholder="目标环境中的绝对路径或 ~ 开头" value="">' +
    '<p class="hint">目录须已存在于目标运行环境。</p></div></div>'

  const gitBlock = isGit
    ? '<div class="branch-block" data-branch-git hidden><h4>' + icon('git-branch') + '代码起点 <small>仅独立 Worktree</small></h4>' +
      sel('base', [['HEAD', '当前 HEAD'], ['dirty', 'HEAD + 未提交修改'], ['ref', '指定分支或提交…']]) +
      '<div data-branch-when="base:ref" hidden>' +
      label('分支或提交', 'baseRef') +
      '<input name="baseRef" id="' + fid('baseRef') + '" maxlength="200" placeholder="分支名或提交哈希" value="" list="branch-base-list">' +
      '<datalist id="branch-base-list">' + (gitInfo.local || []).map((b) => '<option value="' + esc(b) + '">').join('') + '</datalist></div>' +
      label('Git 分支名（留空自动命名）', 'branchName') +
      '<input name="branchName" id="' + fid('branchName') + '" maxlength="81" placeholder="' + esc((data.settings?.branchPrefix || 'wyrm') + '/my-task') + '" value="">' +
      '<div data-branch-when="base:dirty" hidden><label class="branch-check"><input type="checkbox" name="includeUntracked" checked> 一并复制未跟踪的新文件</label></div>' +
      '</div>'
    : ''

  const runtimeBlock =
    '<div class="branch-block"><h4>' + icon('sliders-horizontal') + '运行配置</h4>' +
    label('运行环境', 'environmentId') +
    sel('environmentId', [['inherit', '继承 · ' + envName(envId)], ...envs.map((e) => [e.id, e.name + ' · ' + (envConnectionNames[envStateOf(e.id)] || '')])]) +
    label('模型', 'model') +
    sel('model', [['inherit', '继承 · ' + (source.model || '本地工具模式')], ...data.models.map((m) => [m.key, m.label])]) +
    (effortLevels.length > 1 ? label('思考强度', 'thinkingLevel') +
      sel('thinkingLevel', [['inherit', '继承'], ...effortLevels.map((v) => [v, effortNames[v] || v])]) : '') +
    label('权限', 'permission') +
    sel('permission', [['inherit', '继承 · ' + (permissionNames[parentMode] || '询问')],
      ...['read', 'ask', 'plan', 'full'].filter((k) => branchPermRank[k] <= (branchPermRank[parentMode] ?? 1)).map((k) => [k, permissionNames[k]])]) +
    '<p class="hint">分支权限不会宽于当前会话。</p></div>'

  const taskBlock =
    '<div class="branch-block"><label class="branch-check"><input type="checkbox" name="startNow"> 创建后立即执行任务</label>' +
    label('分支任务（可先暂存，稍后执行）', 'task') +
    '<textarea name="task" id="' + fid('task') + '" rows="4" maxlength="32000" placeholder="描述交给分支的任务；不勾选立即执行时会保存为暂存任务"></textarea>' +
    '<p class="hint">暂存任务会显示在分支会话的执行页，可随时开始或清除。</p></div>'

  show('高级创建分支',
    '<div class="branch-advanced">' +
    label('分支名称（留空自动编号）', 'title') +
    '<input name="title" id="' + fid('title') + '" maxlength="100" placeholder="分支 3" value="">' +
    contextBlock + workspaceBlock + gitBlock + runtimeBlock + taskBlock +
    '<div class="ins-notice warn" data-branch-conflict hidden>' + icon('circle-alert') +
    '<div class="grow"><b>共享目录冲突风险</b><p>当前会话有 Agent 正在此目录运行，两个会话同时写入可能互相覆盖。推荐改用独立 Worktree。</p></div></div>' +
    '</div>',
    '创建分支',
    async (p) => {
      const context = p.context || 'full'
      let wsMode = p.workspace || 'shared'
      const crossEnv = p.environmentId && p.environmentId !== 'inherit'
      if (context === 'from') {
        if (!p.fromMessage) throw Error('请选择分支起点消息')
        if (crossEnv) throw Error('「从指定消息」暂不支持跨环境，请选择继承环境')
        if (wsMode === 'worktree' || wsMode === 'existing-worktree') throw Error('「从指定消息」暂不支持 Worktree，请改用共享或其他目录')
      }
      if (wsMode === 'directory' && !String(p.dirPath || '').trim()) throw Error('请填写目标目录路径')
      if (wsMode === 'existing-worktree' && !p.worktreePath) throw Error('请选择已有 Worktree')
      if (p.startNow === 'on' && !String(p.task || '').trim()) throw Error('请填写要执行的任务，或取消「立即执行」')
      if (p.startNow === 'on' && !(p.model && p.model !== 'inherit') && !source.model) throw Error('当前会话未选择模型，无法立即执行；请选择模型或取消「立即执行」')
      if (wsMode === 'worktree' && p.base === 'ref' && !String(p.baseRef || '').trim()) throw Error('请填写起点分支或提交')
      if (wsMode === 'worktree' && p.branchName?.trim() && !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,80}$/.test(p.branchName.trim())) throw Error('Git 分支名无效：以字母或数字开头，仅含字母、数字、. _ / -，最多 81 个字符')
      const workspace = { mode: wsMode }
      if (wsMode === 'worktree') {
        if (p.branchName?.trim()) workspace.branchName = p.branchName.trim()
        if (p.base === 'dirty') { workspace.includeUncommitted = true; workspace.includeUntracked = p.includeUntracked === 'on' }
        else if (p.base === 'ref') workspace.base = p.baseRef.trim()
      }
      if (wsMode === 'existing-worktree') workspace.path = p.worktreePath
      if (wsMode === 'directory') workspace.path = p.dirPath.trim()
      const overrides = {
        ...(p.model && p.model !== 'inherit' ? { model: p.model } : {}),
        ...(p.thinkingLevel && p.thinkingLevel !== 'inherit' ? { thinkingLevel: p.thinkingLevel } : {}),
        ...(p.permission && p.permission !== 'inherit' ? { permission: p.permission } : {}),
      }
      let result
      if (context === 'from') {
        // fork_at 负责对话截断（含模型记录检查点）；其余选项在新分支上补齐。
        // 分支一旦创建就不再抛错重试（否则弹窗重试会再次 fork 出重复分支）：后续设置失败时
        // 汇总未生效项、切到已创建的分支并明确提示。
        const branchId = await api('fork_at', { id: sessionId, messageId: p.fromMessage, position: 'after' })
        const failed = []
        const step = async (name, fn) => { try { await fn() } catch (error) { failed.push(name + '（' + (error.message || error) + '）') } }
        if (p.title?.trim()) await step('重命名', () => api('rename', { id: branchId, title: p.title.trim() }))
        if (wsMode === 'directory') await step('工作目录', () => api('session_cwd', { id: branchId, cwd: workspace.path }))
        if (overrides.model) await step('模型', () => api('model', { id: branchId, key: overrides.model }))
        const patch = {}
        if (overrides.thinkingLevel) patch.thinkingLevel = overrides.thinkingLevel
        if (overrides.permission) patch.permissionMode = overrides.permission
        if (Object.keys(patch).length) await step('会话设置', () => api('session_settings', { id: branchId, patch, ...(overrides.model ? { model: overrides.model } : {}) }))
        if (String(p.task || '').trim()) {
          await step('保存暂存任务', () => api('branch_task_save', { sessionId: branchId, task: p.task.trim() }))
          if (p.startNow === 'on') await step('启动任务', () => api('branch_task_run', { sessionId: branchId }))
        }
        if (failed.length) {
          // 先关弹窗再提示：toast 在弹窗打开时会写进 #problem，随弹窗关闭不可见。
          modal.close()
          toast('分支已创建，但以下设置未生效：' + failed.join('；') + '。已打开新分支，可在会话设置中补设。', 10000)
          await switchTo(branchId)
          return
        }
        result = { sessionId: branchId, started: p.startNow === 'on' }
      } else {
        result = await api('create_branch_advanced', {
          id: sessionId,
          mode: context === 'blank' ? 'blank' : 'full',
          workspace,
          ...(p.title?.trim() ? { title: p.title.trim() } : {}),
          ...(crossEnv ? { environmentId: p.environmentId } : {}),
          ...(overrides.model ? { model: overrides.model } : {}),
          ...(overrides.thinkingLevel ? { thinkingLevel: overrides.thinkingLevel } : {}),
          ...(overrides.permission ? { permission: overrides.permission } : {}),
          ...(String(p.task || '').trim() ? { start: p.startNow === 'on', task: p.task.trim() } : {}),
        })
      }
      toast(result.started ? '分支已创建并开始执行任务' : String(p.task || '').trim() ? '分支已创建，任务已暂存' : '分支已创建')
      await switchTo(result.sessionId)
    },
  )
  const form = modal.querySelector('form')
  const sync = () => {
    const val = (name) => form.querySelector('[name=' + name + ']')?.value
    const checked = (name) => form.querySelector('[name=' + name + ']')?.checked
    for (const el of form.querySelectorAll('[data-branch-when]')) {
      const [key, want] = el.dataset.branchWhen.split(':')
      el.hidden = want === 'on' ? !checked(key) : val(key) !== want
    }
    const conflict = form.querySelector('[data-branch-conflict]')
    if (conflict) conflict.hidden = !(val('workspace') === 'shared' && data.busy.includes(sessionId))
    // 「从指定消息」与跨环境不支持 Worktree：动态禁用并回落共享。
    const noWorktree = val('context') === 'from' || (val('environmentId') && val('environmentId') !== 'inherit')
    const ws = form.querySelector('[name=workspace]')
    for (const opt of ws.options) if (['worktree', 'existing-worktree'].includes(opt.value)) opt.disabled = noWorktree
    if (noWorktree && ['worktree', 'existing-worktree'].includes(ws.value)) ws.value = 'shared'
    const envSel = form.querySelector('[name=environmentId]')
    if (envSel) envSel.disabled = val('context') === 'from'
    if (val('context') === 'from' && envSel.value !== 'inherit') envSel.value = 'inherit'
    const git = form.querySelector('[data-branch-git]')
    if (git) git.hidden = val('workspace') !== 'worktree'
  }
  form.addEventListener('change', sync)
  sync()
  localIcons(form)
}
