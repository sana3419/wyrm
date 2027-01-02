// Agent preset editor. Preset CRUD is persisted through the workbench API;
// the main session only sends presetId when launching a child.
;(() => {
  const dlg = document.getElementById('agentPresetDialog')
  if (!dlg) return
  let draft = null
  let saving = false

  const modelOptions = () => {
    const items = (data.providers || []).flatMap((p) => (p.models || []).map((m) => [p.id + '/' + m.id, p.id + '/' + m.id]))
    return '<option value="">跟随会话</option>' + items.map(([value]) => '<option value="' + esc(value) + '">' + esc(value) + '</option>').join('')
  }
  const effortOptions = () => '<option value="">跟随会话</option>' + ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((v) => '<option value="' + v + '">' + v + '</option>').join('')
  const permissionOptions = () => [['inherit', '跟随会话'], ['read', '只读'], ['ask', '询问'], ['full', '完全访问']].map(([v, t]) => '<option value="' + v + '">' + t + '</option>').join('')

  function render() {
    if (!draft) return
    dlg.innerHTML = `<form class="agent-preset-editor">
      <header><h2>${draft.id ? '编辑 Agent 预设' : '新建 Agent 预设'}</h2><span class="grow"></span><button type="button" class="icon" data-ap-close title="关闭">${icon('x')}</button></header>
      <div class="agent-preset-editor-body">
        <div class="agent-preset-fields">
          <div class="row2">
            <div class="field"><label>名称</label><input name="name" maxlength="64" value="${esc(draft.name)}" placeholder="例如：代码审查员"></div>
            <div class="field"><label>模型</label><select name="model">${modelOptions()}</select></div>
          </div>
          <div class="field"><label>用途说明</label><input name="description" maxlength="280" value="${esc(draft.description)}" placeholder="这个预设适合处理什么任务？"></div>
          <div class="row2">
            <div class="field"><label>思考强度</label><select name="effort">${effortOptions()}</select></div>
            <div class="field"><label>权限</label><select name="permission">${permissionOptions()}</select></div>
          </div>
          <div class="field"><label>系统提示词</label><textarea name="systemPrompt" rows="9" maxlength="16000" placeholder="你是一个只读代码审查员…">${esc(draft.systemPrompt)}</textarea></div>
          <div class="field"><label>输出格式</label><textarea name="outputFormat" rows="4" maxlength="4000" placeholder="每条问题必须包含 path:line、严重度、置信度。">${esc(draft.outputFormat)}</textarea></div>
          <label class="agent-preset-enabled"><input type="checkbox" name="enabled" ${draft.enabled ? 'checked' : ''}> 启用此预设</label>
        </div>
        <aside class="agent-preset-preview"><h3>最终提示词预览</h3><pre></pre></aside>
      </div>
      <footer><button type="button" class="btn" data-ap-close>取消</button><button type="submit" class="btn primary">保存预设</button></footer>
    </form>`
    dlg.querySelector('[name="model"]').value = draft.model || ''
    dlg.querySelector('[name="effort"]').value = draft.effort || ''
    dlg.querySelector('[name="permission"]').value = draft.permission || 'inherit'
    dlg.querySelector('form').addEventListener('input', updatePreview)
    dlg.querySelector('form').addEventListener('submit', save)
    dlg.querySelectorAll('[data-ap-close]').forEach((b) => b.addEventListener('click', close))
    updatePreview()
    if (typeof localIcons === 'function') localIcons(dlg)
  }

  function updatePreview() {
    const form = dlg.querySelector('form')
    if (!form) return
    const prompt = form.elements.systemPrompt.value.trim()
    const format = form.elements.outputFormat.value.trim()
    dlg.querySelector('.agent-preset-preview pre').textContent = (prompt || '（角色提示词）') + '\n\n' + (format ? '输出格式：\n' + format : '') + '\n\n任务：\n（由主会话传入）'
  }

  async function openEditor(preset) {
    draft = preset ? { ...preset } : { id: '', name: '', description: '', model: '', effort: '', permission: 'inherit', systemPrompt: '', outputFormat: '', enabled: true }
    render()
    if (!dlg.open) dlg.showModal()
  }

  async function save(event) {
    event.preventDefault()
    if (saving) return
    const form = dlg.querySelector('form')
    const payload = {
      id: draft.id || undefined,
      name: form.elements.name.value.trim(),
      description: form.elements.description.value.trim(),
      model: form.elements.model.value,
      effort: form.elements.effort.value,
      permission: form.elements.permission.value,
      systemPrompt: form.elements.systemPrompt.value,
      outputFormat: form.elements.outputFormat.value,
      enabled: form.elements.enabled.checked,
    }
    const submit = form.querySelector('[type="submit"]')
    saving = true
    if (submit) submit.disabled = true
    try {
      await api('agent_preset_save', { preset: payload })
      await reloadSettingsData()
      close()
      if (modal.open && modal.classList.contains('settings-modal')) renderSettingsPanel()
      toast('预设已保存')
    } catch (error) { toast('保存失败：' + error.message) }
    finally {
      saving = false
      if (submit) submit.disabled = false
    }
  }

  function close() { if (dlg.open) dlg.close() }
  dlg.addEventListener('cancel', (event) => { event.preventDefault(); close() })
  window.AgentPresetsUI = { openEditor }
})()
