// ── Wyrm Flow 原生宽画布 ─────────────────────────────────────────────────────
// 本文件在 app.js 之前加载（index.html 由主会话接线），函数只在运行期被调用，
// 可安全引用 app.js 全局（esc/icon/btn/ib/api/localIcons/toast/data）。
// 仅暴露 window.openFlowCanvas(workflowId?)；其余全部封闭在 IIFE 内，避免全局冲突。
// 样式全部作用域在 .flowx 全屏 <dialog>（顶层）内，延续 --ink/--muted/--surface/
// --rule/--accent/--ok 变量与深浅主题；提示/浮层都挂在对话框内部，不受顶层遮挡。
;(() => {
  'use strict'

  // —— 节点卡片尺寸（端口坐标依赖常量，CSS 同步固定） ——
  const NW = 240, NH = 132
  // 视口策略：全图（fit）保证全部节点可见；编辑视图以可读缩放下限聚焦节点，其余靠平移/小地图/全图到达。
  const READABLE_MIN_ZOOM = 0.8
  const FIT_MIN_ZOOM = 0.25
  const SEMANTIC_FAR = 0.65   // 低于此缩放隐藏次要操作
  const SEMANTIC_TINY = 0.45  // 再低时简化摘要，保留类型/名称/状态
  const MINI_W = 140, MINI_H = 90
  const GROUPS = ['逻辑', '模型', '工具', '代码', '插件']

  // 字段描述：text/area/num/sel/json/code；json 宽松解析（JSON 或 {{表达式}}）。
  const T = (key, label, ph = '') => ({ key, label, type: 'text', ph })
  const A = (key, label, rows = 3, ph = '') => ({ key, label, type: 'area', rows, ph })
  const N = (key, label, ph = '') => ({ key, label, type: 'num', ph })
  const S = (key, label, opts) => ({ key, label, type: 'sel', opts })
  const J = (key, label, ph = '') => ({ key, label, type: 'json', ph })
  const C = (key, label, rows = 8) => ({ key, label, type: 'code', rows })

  const LOOP_FIELDS = [N('max', '最大次数', '10'), T('until', '停止条件', '{{loop.index}} >= 5 或留空')]
  const KINDS = {
    start: { label: '开始', icon: 'play', group: '逻辑', noIn: true, hint: '工作流入口，原样输出运行参数。', fields: [] },
    input: { label: '输入', icon: 'log-in', group: '逻辑', noIn: true, hint: '读取运行参数，下游用 {{input.字段}} 引用。', fields: [] },
    output: { label: '输出', icon: 'log-out', group: '逻辑', noOut: true, hint: '工作流出口：输出 value 作为本次运行结果；留空透传上游结果。要落库文件请用「保存产物」节点。', fields: [J('value', '输出值', '{{nodes.x.outputs}} 或 JSON')] },
    end: { label: '结束', icon: 'flag', group: '逻辑', noOut: true, hint: '工作流出口；value 留空透传上游结果。', fields: [J('value', '输出值')] },
    set: { label: '设变量', icon: 'variable', group: '逻辑', hint: '把 value 作为本节点输出，供 {{nodes.本ID.outputs}} 引用。', fields: [J('value', '值', 'JSON 或 {{表达式}}')] },
    if: { label: '条件', icon: 'git-branch', group: '逻辑', hint: 'cond 为真走「满足」分支，否则走「不满足」。', fields: [T('cond', '条件', '{{nodes.check.outputs.ok}}')], branches: 'fixed' },
    switch: { label: '分支', icon: 'git-fork', group: '逻辑', hint: 'value 与分支键匹配；无匹配走 default。', fields: [T('value', '匹配值', '{{nodes.x.outputs.kind}}')], branches: 'dynamic', addLabel: '添加分支键' },
    loop: { label: '循环', icon: 'repeat', group: '逻辑', hint: '重复执行循环体，until 为真或达到上限停止。', fields: LOOP_FIELDS, body: true, adv: [J('initial', '初始状态')] },
    while: { label: 'While', icon: 'refresh-cw', group: '逻辑', hint: '同循环：until 满足即停。', fields: LOOP_FIELDS, body: true, adv: [J('initial', '初始状态')] },
    for: { label: 'For', icon: 'hash', group: '逻辑', hint: '按次数循环，{{loop.index}} 从 0 起。', fields: LOOP_FIELDS, body: true, adv: [J('initial', '初始状态')] },
    foreach: { label: '遍历', icon: 'list', group: '逻辑', hint: '对 items 每项执行循环体，{{loop.item}}/{{loop.index}} 可用。', fields: [J('items', '列表', '["a","b"] 或 {{nodes.x.outputs.items}}'), N('concurrency', '并发数', '1'), S('onError', '出错时', [['stop', '停止整体'], ['skip', '跳过该项']])], body: true },
    parallel: { label: '并行', icon: 'layers', group: '逻辑', hint: '各分支并行执行；汇聚方式决定输出。', fields: [S('join', '汇聚', [['all', '全部结果'], ['any', '任一成功']])], branches: 'dynamic', addLabel: '添加并行分支' },
    wait: { label: '等待', icon: 'timer', group: '逻辑', hint: '等待指定毫秒（上限 60000）。', fields: [N('ms', '毫秒', '1000')] },
    human: { label: '人工确认', icon: 'user-check', group: '逻辑', hint: '运行时暂停，等待用户在底部面板批准/拒绝。', fields: [T('prompt', '提示', '请确认是否继续')] },
    code: { label: '代码', icon: 'code', group: '代码', hint: '定义 main(inputs) 返回结果；在所选运行环境执行。', fields: [S('language', '语言', [['python', 'Python'], ['javascript', 'JavaScript (Node)'], ['shell', 'Shell']]), C('code', '代码'), J('inputs', '输入', '{"x": "{{input.x}}"}')], adv: [T('scriptPath', '脚本路径（优先于内联代码）'), T('interpreter', '解释器'), T('cwd', '工作目录'), N('timeoutMs', '超时毫秒', '30000')] },
    search: { label: '搜索', icon: 'search', group: '工具', hint: '调用已配置的 Web Search。', fields: [T('query', '查询', '{{input.q}}')], adv: [N('maxResults', '结果数', '5')] },
    fetch: { label: '抓取网页', icon: 'globe', group: '工具', hint: '调用已配置的 Web Fetch。', fields: [T('url', '网址', 'https://…')], adv: [N('maxChars', '最大字符', '4000')] },
    http: { label: 'HTTP', icon: 'send', group: '工具', hint: '自定义请求；认证经密钥库引用，不写明文。', fields: [S('method', '方法', ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD'].map((m) => [m, m])), T('url', '地址', 'https://…')], adv: [J('headers', '请求头'), J('body', '请求体'), T('authRef', '密钥引用')] },
    model: { label: '模型', icon: 'sparkles', group: '模型', hint: '调用已配置模型；按节点 model → 用途默认（默认 flow）→ chat 默认解析。', fields: [A('prompt', '提示词', 5, '{{input.task}}')], adv: [T('model', '模型标识（provider/model）'), S('purpose', '用途', [['flow', 'Flow'], ['chat', '对话'], ['title', '标题'], ['summary', '摘要']]), T('systemPrompt', '系统提示词'), N('maxTokens', '最大输出 Token', '4096'), N('temperature', '温度', '0.7'), S('format', '输出格式', [['text', '文本'], ['json', 'JSON']])] },
    image: { label: '图片生成', icon: 'image', group: '模型', hint: '生成图片，产物入资源库。需在设置 → 媒体预设配置服务；未配置会明确失败，不自动模拟。', fields: [A('prompt', '提示词', 3), N('n', '数量', '1'), T('size', '尺寸', '1024x1024')], adv: [T('preset', '服务预设 ID'), J('config', '服务配置（空对象不遮蔽预设）'), T('reference', '参考图'), N('seed', '种子')] },
    video: { label: '视频生成', icon: 'video', group: '模型', hint: '异步任务：提交后在任务中心跟踪。需在设置 → 媒体预设配置服务；未配置不会创建任务。', fields: [A('prompt', '提示词', 3)], adv: [N('duration', '时长秒', '4'), T('ratio', '画幅', '16:9'), T('resolution', '分辨率', '720p'), T('preset', '服务预设 ID'), J('config', '服务配置（空对象不遮蔽预设）')] },
    tts: { label: '语音合成', icon: 'volume-2', group: '模型', hint: '文本转语音，产物入资源库。需在设置 → 媒体预设配置服务与凭据引用。', fields: [A('text', '文本', 4)], adv: [T('voice', '音色', 'default'), T('language', '语言', 'zh'), N('speed', '语速', '1'), T('format', '格式', 'wav'), T('preset', '服务预设 ID'), J('config', '服务配置（空对象不遮蔽预设）')] },
    asr: { label: '语音识别', icon: 'mic', group: '模型', hint: '音频转文字。需在设置 → 媒体预设配置服务与凭据引用。', fields: [T('audio', '音频路径或资源 ID')], adv: [T('language', '语言', 'zh'), T('preset', '服务预设 ID'), J('config', '服务配置（空对象不遮蔽预设）')] },
    artifact: { label: '保存产物', icon: 'package', group: '工具', hint: '把文本或结构化输出保存到 Host 资源库，带 runId/sourceNode。职责是落库文件，不改变工作流输出（输出请用「输出/结束」节点）。', fields: [T('name', '文件名', 'report.md'), T('mimeType', 'MIME', 'text/markdown'), J('value', '内容', '{{nodes.report.outputs.text}}')] },
    subflow: { label: '子流程', icon: 'workflow', group: '逻辑', hint: '调用另一个已保存的工作流。', fields: [T('workflow', '工作流 ID')], adv: [J('params', '传入参数')] },
  }
  // 嵌套子图的简化编辑只放叶子节点（容器嵌套请用外层图或子流程）。
  const LEAF_KINDS = ['set', 'wait', 'human', 'code', 'search', 'fetch', 'http', 'model', 'image', 'video', 'tts', 'asr', 'artifact', 'subflow', 'output']
  const metaOf = (kind) => KINDS[kind] || { label: kind, icon: 'puzzle', group: '插件', generic: true, hint: '插件能力节点，参数按能力契约填写。', fields: [] }

  // 节点库收敛展示：入口(开始/输入)、出口(输出/结束)、循环模式(Loop/While/For)。
  // 只收敛库入口的展示与选择；落盘 kind 仍是旧值（start/input/output/end/loop/while/for），旧工作流完全兼容。
  const LIB_MODES = {
    entry: {
      label: '入口', icon: 'log-in', group: '逻辑',
      hint: '工作流入口：开始=原样输出运行参数；输入=读取运行参数 {{input.字段}}。',
      modes: [['start', '开始'], ['input', '输入']],
    },
    exit: {
      label: '出口', icon: 'log-out', group: '逻辑',
      hint: '工作流出口：输出=输出 value；结束=value 留空透传上游结果。保存文件请用「保存产物」节点。',
      modes: [['output', '输出'], ['end', '结束']],
    },
    loop: {
      label: '循环', icon: 'repeat', group: '逻辑',
      hint: '循环模式：Loop=按上限/停止条件；While=until 满足即停；For=按次数，{{loop.index}} 从 0 起。',
      modes: [['loop', 'Loop'], ['while', 'While'], ['for', 'For']],
    },
  }
  const CONVERGED_KINDS = new Set(Object.values(LIB_MODES).flatMap((g) => g.modes.map(([k]) => k)))
  let libMode = { entry: 'start', exit: 'end', loop: 'loop' }

  // —— 模块级状态（单实例对话框，跨开关保留运行/快照） ——
  let dlg = null
  let wf = null, savedJson = '', savedAt = 0
  let sel = null, pending = null, drag = null, suppressClick = false
  let view = { x: 60, y: 60, z: 1 }
  let undoStack = [], redoStack = []
  let errs = [], runInfo = null, runError = '', runErrNode = '', running = false
  let logs = [], activeTab = 'rec', bottomOpen = false, propsTab = 'config'
  let pluginCaps = [], flowIds = []
  let humanReq = null, humanBusy = false, es = null
  const approvalQueue = new FlowApprovalQueue()
  let lastRunParams = '{}', debugTarget = null
  let edgeFrame = 0, toastTimer = 0
  // 画布内图片预览（第二阶段 01）：复用 ImageViewer 的视图与操作，浮在画布顶层；不关闭画布、不新建弹窗。
  let imgView = null, imgViewReturnFocus = null, imgViewReturnId = ''
  // 运行停止（UI 专用 flow_cancel，按 runId 精确取消）与历史只读查看。
  let activeRunId = '', stopState = '', stopPoll = 0   // stopState: '' | 'pending'（已请求停止，等待引擎/记录确认，不提前宣告已停止）
  // 运行开始时固定的归属（owner 会话 / 环境）与请求序号：停止按固定 owner+runId 精确取消，过期请求不得回写其它运行。
  let activeRunOwner = '', activeRunEnv = '', runSeq = 0
  let histView = null, histReturnFocus = null
  const viewCache = new Map()   // wfId -> {view, sel}
  const resCache = new Map()    // resId -> {data, truncated, mime}
  let seq = 0
  // 视口模式：'all' 全图（全部节点可见）/ 'edit' 可读编辑 / 'custom' 用户平移缩放；viewBeforeFit 用于「全图 ↔ 上次视口」切换。
  let viewMode = 'edit', viewBeforeFit = null
  // 运行终态：completed | failed | rejected | cancelled（拒绝/取消绝不显示为已完成）。
  let runOutcome = '', runRejectedNode = ''
  // 侧栏开关（节点库/属性面板可收起，属性面板选中节点后可加宽），跨开关保留在本地偏好。
  let panels = loadPanels()
  function loadPanels() {
    let saved = {}
    try { saved = JSON.parse(localStorage.wyrmFlowPanels || '{}') || {} } catch {}
    return { lib: saved.lib !== false, props: saved.props !== false, wide: saved.wide === true }
  }
  function savePanels() { try { localStorage.wyrmFlowPanels = JSON.stringify(panels) } catch {} }
  function applyPanels() {
    const main = q('.fx-main')
    if (!main) return
    // 「选中后才给属性页更多宽度」：未选中节点时即使勾选加宽也保持常规宽度。
    const wide = panels.wide && panels.props && !!sel
    main.classList.toggle('fx-lib-collapsed', !panels.lib)
    main.classList.toggle('fx-props-collapsed', !panels.props)
    main.classList.toggle('fx-props-wide', wide)
    const lt = q('.fx-lib-toggle'), pt = q('.fx-props-toggle'), wt = q('.fx-props-widebtn')
    if (lt) {
      lt.innerHTML = icon(panels.lib ? 'panel-left-close' : 'panel-left-open')
      lt.title = panels.lib ? '收起节点库' : '展开节点库'
      lt.setAttribute('aria-label', lt.title)
      lt.setAttribute('aria-expanded', String(panels.lib))
      icons(lt)
    }
    if (pt) {
      pt.innerHTML = icon(panels.props ? 'panel-right-close' : 'panel-right-open')
      pt.title = panels.props ? '收起属性面板' : '展开属性面板'
      pt.setAttribute('aria-label', pt.title)
      pt.setAttribute('aria-expanded', String(panels.props))
      icons(pt)
    }
    if (wt) {
      wt.disabled = !sel || !panels.props
      wt.innerHTML = icon(wide ? 'minimize-2' : 'maximize-2')
      wt.title = !sel ? '选中节点后可加宽属性面板' : wide ? '还原属性面板宽度' : '加宽属性面板'
      wt.setAttribute('aria-label', wt.title)
      wt.setAttribute('aria-pressed', String(wide))
      icons(wt)
    }
    const rl = q('.fx-reopen-lib'), rp = q('.fx-reopen-props')
    if (rl) { rl.hidden = panels.lib; rl.innerHTML = icon('panel-left-open') + '<span>节点库</span>'; icons(rl) }
    if (rp) { rp.hidden = panels.props; rp.innerHTML = icon('panel-right-open') + '<span>属性</span>'; icons(rp) }
    savePanels()
    // 栏宽变化后画布尺寸随之变化，下一帧重算小地图视口，并保证选中节点仍可见（必要时最小平移）。
    requestAnimationFrame(() => {
      layoutStageChrome()
      renderMinimap()
      if (dlg?.open) ensureSelectedVisible()
    })
  }

  // —— 小工具 ——
  // CSS 倍率（ui-scale）可能由公共样式施加在 body/顶层 dialog 上：不读变量、不重复乘倍率，
  // 直接用「视觉宽度 / 布局宽度」实测倍率，把指针视口坐标换算为布局坐标。
  const layoutZoom = (el) => {
    if (!el || !el.clientWidth) return 1
    const w = el.getBoundingClientRect().width
    return w > 0 ? w / el.clientWidth : 1
  }
  const stageZoom = (stage = q('.fx-stage')) => layoutZoom(stage)
  const q = (s) => dlg.querySelector(s)
  const qa = (s) => [...dlg.querySelectorAll(s)]
  const icons = (box) => { if (typeof localIcons === 'function') localIcons(box || dlg) }
  const clone = (x) => JSON.parse(JSON.stringify(x))
  const hhmm = (t) => new Date(t).toTimeString().slice(0, 5)
  const hms = () => new Date().toTimeString().slice(0, 8)
  const jstr = (v) => (typeof v === 'string' ? v : JSON.stringify(v))
  const pretty = (v) => (v === undefined ? '' : JSON.stringify(v, null, 2))
  const cut = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s }
  const isTyping = (el) => el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)
  // 宽松解析：空→删除；JSON 成功→类型值；失败→原字符串（表达式/普通文本）。
  const parseLenient = (s) => {
    const t = String(s ?? '').trim()
    if (!t) return undefined
    try { return JSON.parse(t) } catch { return t }
  }
  const isExpr = (s) => typeof s === 'string' && s.includes('{{')
  // 内部提示：全局 #toast 位于顶层对话框之下不可见，画布内自带提示条。
  function notify(msg, ms = 3200) {
    if (!dlg || !dlg.open) { if (typeof toast === 'function') toast(msg, ms); return }
    const el = q('.fx-toast')
    el.textContent = msg
    el.style.display = 'block'
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { el.style.display = 'none' }, ms)
  }
  function log(msg, level = '') {
    logs.push({ t: hms(), msg, level })
    if (logs.length > 300) logs.shift()
    if (bottomOpen && activeTab === 'log') {
      const box = q('.fx-loglist')
      if (box) {
        box.insertAdjacentHTML('beforeend', logRow(logs[logs.length - 1]))
        while (box.children.length > 300) box.firstChild.remove()
        box.scrollTop = box.scrollHeight
      }
    }
    const badge = q('[data-tabcount="log"]')
    if (badge) badge.textContent = logs.length || ''
  }
  const logRow = (l) => `<div class="fx-logrow ${l.level === 'err' ? 'fx-bad-text' : ''}"><span>${esc(l.t)}</span>${esc(l.msg)}</div>`

  // —— 图数据 ——
  const nodeById = (id) => (wf?.nodes || []).find((n) => n.id === id)
  function walkNodes(nodes, fn) {
    for (const n of nodes || []) {
      fn(n)
      if (n.body) walkNodes(n.body.nodes, fn)
      if (n.branches) for (const b of Object.values(n.branches)) walkNodes(b.nodes, fn)
    }
  }
  const allIds = () => { const ids = []; walkNodes(wf?.nodes, (n) => ids.push(n.id)); return ids }
  function genId(kind) {
    const used = new Set(allIds())
    const base = String(kind || 'n').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'n'
    let id
    do { id = base + '-' + (++seq).toString(36) + Date.now().toString(36).slice(-3) } while (used.has(id))
    return id
  }
  const posOf = (id) => (wf.ui?.pos?.[id]) || { x: 60, y: 60 }
  function setPos(id, x, y) { (wf.ui ??= {}).pos ??= {}; wf.ui.pos[id] = { x: Math.round(x), y: Math.round(y) } }
  const isDirty = () => wf && JSON.stringify(wf) !== savedJson
  function markDirty() { renderSaved() }

  function pushUndo(snap) {
    undoStack.push(snap || JSON.stringify(wf))
    if (undoStack.length > 100) undoStack.shift()
    redoStack = []
    renderUndoBtns()
  }
  function applySnapshot(json) {
    wf = JSON.parse(json)
    wf.ui ??= { pos: {} }
    if (sel && !nodeById(sel)) sel = null
    if (pending) clearPending()
    renderAll()
  }
  function doUndo() {
    if (!undoStack.length) return notify('没有可撤销的操作')
    redoStack.push(JSON.stringify(wf))
    applySnapshot(undoStack.pop())
    renderUndoBtns()
  }
  function doRedo() {
    if (!redoStack.length) return notify('没有可重做的操作')
    undoStack.push(JSON.stringify(wf))
    applySnapshot(redoStack.pop())
    renderUndoBtns()
  }
  function renderUndoBtns() {
    const u = q('[data-a="fc-undo"]'), r = q('[data-a="fc-redo"]')
    if (u) u.disabled = !undoStack.length
    if (r) r.disabled = !redoStack.length
  }

  // 子图（循环体/分支）简化为顺序链：结构调整后重建串联连线。
  function rechain(sub) {
    sub.edges = (sub.nodes || []).slice(1).map((n, i) => ({ from: sub.nodes[i].id, to: n.id }))
  }
  function subOf(n, scope) {
    if (scope === 'body') return (n.body ??= { nodes: [], edges: [] })
    const key = scope.slice(2)
    n.branches ??= {}
    return (n.branches[key] ??= { nodes: [], edges: [] })
  }
  function wouldCycle(from, to) {
    const reach = new Set([to]), stack = [to]
    while (stack.length) {
      const cur = stack.pop()
      if (cur === from) return true
      for (const e of wf.edges) if (e.from === cur && !reach.has(e.to)) { reach.add(e.to); stack.push(e.to) }
    }
    return false
  }
  function addEdge(from, to) {
    if (from === to) return notify('不能连接到节点自身')
    if (wf.edges.some((e) => e.from === from && e.to === to)) return notify('两个节点已连接')
    if (wouldCycle(from, to)) return notify('会形成循环依赖；循环请用 Loop/ForEach 容器')
    pushUndo()
    const source = nodeById(from)
    const kind = source && ['loop', 'while', 'for', 'foreach'].includes(source.kind) ? 'loop' : source?.branches ? 'branch' : 'normal'
    wf.edges.push({ from, to, kind })
    renderEdges()
    renderMinimap()
    markDirty()
    log(`连线 ${from} → ${to}`)
  }
  function removeEdge(i) {
    const e = wf.edges[i]
    if (!e) return
    pushUndo()
    wf.edges.splice(i, 1)
    renderEdges()
    markDirty()
    notify('已断开连线 ' + e.from + ' → ' + e.to + '（可撤销）')
  }
  function addNode(kind, x, y) {
    const m = metaOf(kind)
    pushUndo()
    const n = { id: genId(kind), kind, params: {} }
    if (m.body) n.body = { nodes: [], edges: [] }
    if (m.branches === 'fixed') n.branches = { then: { nodes: [], edges: [] }, else: { nodes: [], edges: [] } }
    if (m.branches === 'dynamic') n.branches = kind === 'switch' ? { default: { nodes: [], edges: [] } } : { a: { nodes: [], edges: [] }, b: { nodes: [], edges: [] } }
    wf.nodes.push(n)
    setPos(n.id, x, y)
    sel = n.id
    renderWorld()
    renderProps()
    markDirty()
    log('新增节点 ' + n.id + '（' + m.label + '）')
  }
  function removeNode(id) {
    const n = nodeById(id)
    if (!n) return
    pushUndo()
    wf.nodes = wf.nodes.filter((x) => x.id !== id)
    wf.edges = wf.edges.filter((e) => e.from !== id && e.to !== id)
    delete wf.ui?.pos?.[id]
    if (sel === id) sel = null
    if (pending && (pending.from === id || pending.to === id)) clearPending()
    renderWorld()
    renderProps()
    markDirty()
    log('删除节点 ' + id)
    notify('已删除节点 ' + id + '（可撤销）')
  }

  // —— 布局 / 视口 ——
  function autoLayout() {
    if (!wf.nodes.length) return
    pushUndo()
    const layer = new Map(wf.nodes.map((n) => [n.id, 0]))
    const indeg = new Map(wf.nodes.map((n) => [n.id, 0]))
    for (const e of wf.edges) if (indeg.has(e.to)) indeg.set(e.to, indeg.get(e.to) + 1)
    const queue = wf.nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id)
    while (queue.length) {
      const id = queue.shift()
      for (const e of wf.edges.filter((x) => x.from === id)) {
        layer.set(e.to, Math.max(layer.get(e.to), layer.get(id) + 1))
        indeg.set(e.to, indeg.get(e.to) - 1)
        if (indeg.get(e.to) === 0) queue.push(e.to)
      }
    }
    const rows = new Map()
    for (const n of wf.nodes) {
      const l = layer.get(n.id) || 0
      if (!rows.has(l)) rows.set(l, [])
      rows.get(l).push(n)
    }
    for (const [l, list] of rows) {
      list.sort((a, b) => posOf(a.id).y - posOf(b.id).y)
      list.forEach((n, i) => setPos(n.id, 60 + l * (NW + 140), 60 + i * (NH + 64)))
    }
    renderWorld()
    viewBeforeFit = null
    fitAllView()
    markDirty()
    log('自动布局')
  }
  function ensurePositions() {
    wf.ui ??= { pos: {} }
    wf.ui.pos ??= {}
    const missing = wf.nodes.filter((n) => !wf.ui.pos[n.id])
    if (!missing.length) return
    // 缺坐标的节点按分层补齐，不打乱已有坐标。
    const saved = clone(wf)
    autoLayoutSilent()
    for (const n of wf.nodes) if (!saved.ui.pos[n.id]) saved.ui.pos[n.id] = wf.ui.pos[n.id]
    wf = saved
  }
  function autoLayoutSilent() {
    const layer = new Map(wf.nodes.map((n) => [n.id, 0]))
    const indeg = new Map(wf.nodes.map((n) => [n.id, 0]))
    for (const e of wf.edges) if (indeg.has(e.to)) indeg.set(e.to, indeg.get(e.to) + 1)
    const queue = wf.nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id)
    while (queue.length) {
      const id = queue.shift()
      for (const e of wf.edges.filter((x) => x.from === id)) {
        layer.set(e.to, Math.max(layer.get(e.to), layer.get(id) + 1))
        indeg.set(e.to, indeg.get(e.to) - 1)
        if (indeg.get(e.to) === 0) queue.push(e.to)
      }
    }
    const rows = new Map()
    for (const n of wf.nodes) {
      const l = layer.get(n.id) || 0
      if (!rows.has(l)) rows.set(l, [])
      rows.get(l).push(n)
    }
    for (const [l, list] of rows) list.forEach((n, i) => setPos(n.id, 60 + l * (NW + 140), 60 + i * (NH + 64)))
  }
  function applyView() {
    const world = q('.fx-world'), stage = q('.fx-stage')
    if (!world) return
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`
    stage.style.backgroundSize = `${24 * view.z}px ${24 * view.z}px`
    stage.style.backgroundPosition = `${view.x}px ${view.y}px`
    // 语义缩放：先隐藏次要操作，再简化摘要；类型/名称/状态保留。
    stage.classList.toggle('fx-zoom-far', view.z < SEMANTIC_FAR)
    stage.classList.toggle('fx-zoom-tiny', view.z < SEMANTIC_TINY)
    if (dlg) dlg.dataset.viewMode = viewMode
    const zl = q('.fx-zoomlabel')
    if (zl) zl.textContent = Math.round(view.z * 100) + '%'
    renderViewTools()
    layoutStageChrome()
    renderMinimap()
  }
  function graphBounds() {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
    for (const n of wf.nodes) {
      const p = posOf(n.id)
      x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y)
      x2 = Math.max(x2, p.x + NW); y2 = Math.max(y2, p.y + NH)
    }
    return { x1, y1, x2, y2 }
  }
  function fitZoom() {
    const stage = q('.fx-stage')
    if (!stage || !wf.nodes.length) return 1
    const { x1, y1, x2, y2 } = graphBounds()
    return Math.max(FIT_MIN_ZOOM, Math.min((stage.clientWidth - 90) / Math.max(x2 - x1, 1), (stage.clientHeight - 90) / Math.max(y2 - y1, 1), 1.25))
  }
  // 全图：保证全部节点完整可见（不设可读下限）。
  function fitAllView() {
    const stage = q('.fx-stage')
    if (!stage || !wf.nodes.length) { view = { x: 60, y: 60, z: 1 }; viewMode = 'edit'; applyView(); return }
    const { x1, y1, x2, y2 } = graphBounds()
    const sw = stage.clientWidth, sh = stage.clientHeight
    const z = fitZoom()
    view = { z, x: (sw - (x2 - x1) * z) / 2 - x1 * z, y: (sh - (y2 - y1) * z) / 2 - y1 * z }
    viewMode = 'all'
    applyView()
  }
  // 编辑视图：不低于可读缩放，聚焦指定节点（默认选中/首个节点）；其余节点通过平移、小地图或「全图」到达。
  function fitEditView(focusId) {
    const stage = q('.fx-stage')
    if (!stage || !wf.nodes.length) { view = { x: 60, y: 60, z: 1 }; viewMode = 'edit'; applyView(); return }
    const fit = fitZoom()
    if (fit >= READABLE_MIN_ZOOM) { fitAllView(); viewMode = 'edit'; applyView(); return }
    const z = READABLE_MIN_ZOOM
    const target = (focusId && nodeById(focusId)) ? focusId : (sel && nodeById(sel)) ? sel : (wf.nodes[0]?.id)
    const p = posOf(target)
    view = { z, x: stage.clientWidth / 2 - (p.x + NW / 2) * z, y: stage.clientHeight / 2 - (p.y + NH / 2) * z }
    viewMode = 'edit'
    applyView()
  }
  // 初始视图：全图能看清（fit ≥ 可读下限）时直接全图；否则用可读编辑视图，并在画布提示「未显示全部节点 · 查看全图」。
  function initialView() {
    if (fitZoom() >= READABLE_MIN_ZOOM) fitAllView()
    else fitEditView(sel)
  }
  function centerOnNode(id, { readable = true } = {}) {
    const stage = q('.fx-stage')
    if (!stage || !nodeById(id)) return
    if (readable) view.z = Math.max(view.z, READABLE_MIN_ZOOM)
    const p = posOf(id)
    view.x = stage.clientWidth / 2 - (p.x + NW / 2) * view.z
    view.y = stage.clientHeight / 2 - (p.y + NH / 2) * view.z
    viewMode = 'custom'
    applyView()
  }
  function centerOn(id) { centerOnNode(id, { readable: true }) }
  // 尺寸变化（折叠节点库/加宽属性/窗口缩放）后：仅当选中节点被视口边缘遮住时做最小平移，
  // 不改缩放、不动用户已手动平移且仍可见的视图。
  let lastStageSize = { w: 0, h: 0 }
  function ensureSelectedVisible() {
    const stage = q('.fx-stage')
    if (!sel || !stage || !dlg?.open || !nodeById(sel)) return false
    const sw = stage.clientWidth, sh = stage.clientHeight
    if (!sw || !sh) return false
    const el = q(`.fx-node[data-node="${CSS.escape(sel)}"]`)
    if (!el) return false
    const r = el.getBoundingClientRect(), sr = stage.getBoundingClientRect()
    if (!r.width || !r.height) return false
    const margin = 16
    const left = r.left - sr.left, top = r.top - sr.top, right = sr.right - r.right, bottom = sr.bottom - r.bottom
    let dx = 0, dy = 0
    if (left < margin) dx = margin - left
    else if (right < margin) dx = -(margin - right)
    if (top < margin) dy = margin - top
    else if (bottom < margin) dy = -(margin - bottom)
    if (!dx && !dy) return false
    // 节点与舞台矩形都在视觉 px；view 为布局 px，需除以倍率。
    const Z = stageZoom(stage) || 1
    view.x += dx / Z
    view.y += dy / Z
    if (viewMode === 'all') viewMode = 'custom'
    applyView()
    return true
  }
  // 当前视口是否完整包含全部节点（用于「查看全图」提示）。
  function allNodesVisible() {
    const stage = q('.fx-stage')
    if (!stage || !wf.nodes.length) return true
    const sw = stage.clientWidth, sh = stage.clientHeight
    if (!sw || !sh) return true
    for (const n of wf.nodes) {
      const p = posOf(n.id)
      const x = p.x * view.z + view.x, y = p.y * view.z + view.y
      if (x < -1 || y < -1 || x + NW * view.z > sw + 1 || y + NH * view.z > sh + 1) return false
    }
    return true
  }
  // 舞台底部 chrome 避让：按实际舞台宽度（布局 px）判断工具条与小地图能否同排；
  // 放不下时把小地图上移到工具条上方（--fx-tools-h 为实测工具条高度），避免遮挡缩放按钮。
  function layoutStageChrome() {
    const stage = q('.fx-stage'), tools = q('.fx-tools'), mini = q('.fx-minimap')
    if (!stage || !tools || !mini) return
    const sw = stage.clientWidth
    if (!sw) return
    const tw = tools.offsetWidth, mw = mini.offsetWidth || MINI_W
    const gap = 10
    const stacked = gap + tw + gap + mw + gap > sw
    stage.style.setProperty('--fx-tools-h', tools.offsetHeight + 'px')
    stage.classList.toggle('fx-chrome-stacked', stacked)
  }
  function renderViewTools() {
    const fit = q('[data-a="fc-fit"]'), selBtn = q('[data-a="fc-sel"]'), runBtn = q('[data-a="fc-runlocate"]'), hint = q('.fx-viewhint')
    if (fit) {
      const toAll = !(viewMode === 'all' && viewBeforeFit)
      fit.innerHTML = icon(toAll ? 'maximize' : 'history')
      fit.title = toAll ? '全图：显示全部节点' : '上次视口'
      fit.setAttribute('aria-label', fit.title)
      fit.setAttribute('aria-pressed', String(viewMode === 'all'))
      icons(fit)
    }
    if (selBtn) {
      selBtn.disabled = !sel
      selBtn.title = sel ? '回到选中节点' : '先选中一个节点'
      selBtn.setAttribute('aria-label', selBtn.title)
    }
    const target = execTarget()
    if (runBtn) {
      runBtn.disabled = !target
      runBtn.title = target ? '定位当前执行节点（' + target + '）' : '当前没有等待人工或失败的节点'
      runBtn.setAttribute('aria-label', runBtn.title)
    }
    if (hint) {
      const show = wf.nodes.length > 0 && !allNodesVisible()
      hint.hidden = !show
      if (show) hint.innerHTML = icon('scan-search') + '<span>未显示全部 ' + wf.nodes.length + ' 个节点</span><b>查看全图</b>'
      if (show) icons(hint)
    }
  }
  function execTarget() {
    if (humanReq?.nodeId && nodeById(humanReq.nodeId)) return humanReq.nodeId
    if (runOutcome === 'rejected' && runRejectedNode && nodeById(runRejectedNode)) return runRejectedNode
    if (runErrNode && nodeById(runErrNode)) return runErrNode
    return ''
  }
  function zoomAt(factor, cx, cy) {
    const stage = q('.fx-stage'), rect = stage.getBoundingClientRect(), Z = stageZoom(stage) || 1
    // 指针坐标为视口视觉 px，先换算成舞台布局 px 再参与 view 计算。
    const px = ((cx ?? rect.left + rect.width / 2) - rect.left) / Z
    const py = ((cy ?? rect.top + rect.height / 2) - rect.top) / Z
    const z2 = Math.max(FIT_MIN_ZOOM, Math.min(2.5, view.z * factor))
    view.x = px - ((px - view.x) / view.z) * z2
    view.y = py - ((py - view.y) / view.z) * z2
    view.z = z2
    viewMode = 'custom'
    applyView()
  }

  // —— 渲染 ——
  function renderAll() {
    renderTop()
    renderLibrary()
    renderWorld()
    renderProps(true)
    renderBottom()
    renderUndoBtns()
    applyPanels()
    applyView()
    icons()
  }
  function renderTop() {
    const name = q('.fx-name')
    if (name && document.activeElement !== name) name.value = wf.name || ''
    renderSaved()
    const run = q('[data-a="fc-run"]')
    if (run) {
      run.disabled = running
      run.innerHTML = running ? icon('loader-circle') + '<span class="fx-btn-label">运行中</span>' : icon('play') + '<span class="fx-btn-label">运行</span>'
      icons(run)
    }
    const stop = q('.fx-top .fx-stopbtn')
    if (stop) {
      stop.hidden = !running
      stop.disabled = !running || stopState === 'pending'
      stop.innerHTML = stopState === 'pending'
        ? icon('loader-circle') + '<span class="fx-btn-label">正在停止…</span>'
        : icon('square') + '<span class="fx-btn-label">停止</span>'
      stop.title = stopState === 'pending' ? '已请求停止，等待运行引擎结束确认（尚未停止）' : '停止本次运行（按 runId 精确取消）'
      stop.setAttribute('aria-busy', stopState === 'pending' ? 'true' : 'false')
      icons(stop)
    }
    const dbg = q('[data-a="fc-debug"]')
    if (dbg) dbg.disabled = running || !sel
  }
  function renderSaved() {
    const el = q('.fx-saved')
    if (!el) return
    const dirty = isDirty()
    el.innerHTML = `<b class="fx-dot ${dirty ? 'fx-dot-warn' : 'fx-dot-ok'}"></b><span class="fx-saved-text">` + esc(dirty ? '未保存更改' : savedAt ? '已保存 ' + hhmm(savedAt) : '已同步') + '</span>'
    el.title = dirty ? '有未保存的修改（含节点位置）' : '与服务器一致'
  }
  function libraryItems() {
    const items = []
    for (const [key, m] of Object.entries(LIB_MODES)) {
      const active = libMode[key] || m.modes[0][0]
      items.push({
        kind: active, key, label: m.label, icon: m.icon, group: m.group, hint: m.hint, modes: m.modes, active,
        search: [m.label, ...m.modes.flat()].join(' ').toLowerCase(),
      })
    }
    for (const [kind, m] of Object.entries(KINDS)) {
      if (CONVERGED_KINDS.has(kind)) continue
      items.push({ kind, label: m.label, icon: m.icon, group: m.group, hint: m.hint, search: [m.label, kind].join(' ').toLowerCase() })
    }
    for (const c of pluginCaps) {
      items.push({ kind: c.id, label: c.id, icon: 'puzzle', group: '插件', hint: c.description || c.id, search: [c.id, c.description || ''].join(' ').toLowerCase() })
    }
    return items
  }
  function renderLibrary() {
    const box = q('.fx-liblist')
    const kw = (q('.fx-libsearch')?.value || '').trim().toLowerCase()
    const items = libraryItems()
    let html = ''
    for (const g of GROUPS) {
      const list = items.filter((it) => it.group === g && (!kw || it.search.includes(kw)))
      if (!list.length) continue
      html += `<div class="fx-libgroup">${esc(g)}</div>`
      for (const it of list) {
        if (it.modes) {
          const activeLabel = it.modes.find(([k]) => k === it.active)?.[1] || it.active
          html += `<div class="fx-libentry">
            <button type="button" class="fx-libitem" draggable="true" data-a="fc-add" data-v="${esc(it.active)}" title="${esc(it.hint + ' 当前模式：' + activeLabel + '；点击添加，下方切换模式')}">${icon(it.icon)}<span class="grow">${esc(it.label)}</span><small>${esc(activeLabel)}</small></button>
            <div class="fx-libmodes" role="group" aria-label="${esc(it.label)}模式">${it.modes.map(([k, l]) => `<button type="button" class="${k === it.active ? 'active' : ''}" data-a="fc-lib-mode" data-v="${esc(it.key)}:${esc(k)}" aria-pressed="${k === it.active}">${esc(l)}</button>`).join('')}</div>
          </div>`
        } else {
          html += `<button type="button" class="fx-libitem" draggable="true" data-a="fc-add" data-v="${esc(it.kind)}" title="${esc(it.hint || it.kind)}">${icon(it.icon)}<span class="grow">${esc(it.label)}</span><small>${esc(it.kind)}</small></button>`
        }
      }
    }
    if (!html) html = '<p class="hint fx-pad">没有匹配的节点</p>'
    if (kw === '' && !pluginCaps.length) html += '<div class="fx-libgroup">插件</div><p class="hint fx-pad">暂无已注册插件能力</p>'
    box.innerHTML = html
    icons(box)
  }
  function summaryOf(n) {
    const p = n.params || {}
    const pick = { start: '工作流入口', input: '读取运行参数', artifact: p.name, code: p.code ? String(p.code).split('\n')[0] : p.language, if: p.cond, switch: p.value, search: p.query, fetch: p.url, http: (p.method || 'GET') + ' ' + (p.url || ''), model: p.prompt, image: p.prompt, video: p.prompt, tts: p.text, asr: p.audio, wait: p.ms != null ? p.ms + ' ms' : '', subflow: p.workflow, foreach: p.items, set: p.value, output: p.value, end: p.value, human: p.prompt, loop: p.max != null ? '≤ ' + p.max + ' 次' : '', while: p.until, for: p.max != null ? '≤ ' + p.max + ' 次' : '' }[n.kind]
    let s = pick == null ? '' : cut(jstr(pick), 90)
    const kids = (n.body?.nodes?.length || 0) + (n.branches ? Object.values(n.branches).reduce((a, b) => a + (b.nodes?.length || 0), 0) : 0)
    if (kids) s = (s ? s + ' · ' : '') + kids + ' 子节点'
    return s
  }
  const errsOf = (id) => errs.filter((e) => e.node === id)
  function statusOf(id) {
    if (humanReq && humanReq.nodeId === id) return { cls: 'fx-st-wait', icon: 'shield-alert', text: '等待人工' }
    if (runOutcome === 'rejected') {
      if (runRejectedNode === id) return { cls: 'fx-st-rejected', icon: 'circle-x', text: '已拒绝' }
      return runInfo ? null : { cls: 'fx-st-idle', icon: 'minus-circle', text: '未执行' }
    }
    if (runOutcome === 'cancelled' && !runInfo) return null
    if (runErrNode === id) return { cls: 'fx-st-bad', icon: 'circle-alert', text: '失败' }
    if (running) return { cls: 'fx-st-run', icon: 'loader-circle', text: '运行中' }
    if (runInfo) {
      const done = runInfo.debugId ? runInfo.debugId === id : Object.hasOwn(runInfo.scope?.nodes || {}, id)
      if (done) return { cls: 'fx-st-ok', icon: 'circle-check', text: '已通过' }
      if (!runInfo.debugId) return { cls: 'fx-st-idle', icon: 'minus-circle', text: '未执行' }
    }
    return null
  }
  // 错误分类：拒绝（EHUMANREJECTED）与取消（ECANCELLED）是独立终态，绝不按失败/已完成混淆。
  function classifyRunError(e, humanNode) {
    const code = e?.code
    if (code === 'EHUMANREJECTED' || code === 'E_HUMAN_REJECTED' || code === 'HUMAN_REJECTED') {
      runOutcome = 'rejected'
      runRejectedNode = e.nodeId || humanNode || ''
      return 'rejected'
    }
    if (code === 'ECANCELLED') { runOutcome = 'cancelled'; return 'cancelled' }
    runOutcome = 'failed'
    return 'failed'
  }
  function typeTagOf(n) {
    const p = n.params || {}
    if (n.kind === 'model') return p.purpose || 'model'
    if (n.kind === 'code') return p.language || 'code'
    if (n.kind === 'http') return p.method || 'GET'
    if (n.kind === 'artifact') return String(p.mimeType || 'artifact').split('/').pop()
    return n.kind
  }
  function modelTagOf(n) {
    const p = n.params || {}
    if (n.kind === 'model') return p.model || ''
    if (['image', 'video', 'tts', 'asr'].includes(n.kind)) return p.preset || ''
    return ''
  }
  function metricsOf(n) {
    const out = runInfo?.scope?.nodes?.[n.id]?.outputs
    if (!out || typeof out !== 'object') return ''
    const usage = out.usage || out.metadata?.usage || {}
    const tokens = usage.total_tokens ?? usage.totalTokens ?? out.tokens
    const ms = out.ms ?? out.durationMs
    const cost = usage.cost ?? out.cost
    return [tokens != null ? tokens + ' tok' : '', ms != null ? ms + ' ms' : '', cost != null ? '$' + cost : ''].filter(Boolean).join(' · ')
  }
  function nodeHtml(n) {
    const m = metaOf(n.kind), p = posOf(n.id)
    const ne = errsOf(n.id), st = statusOf(n.id)
    const cls = ['fx-node']
    if (sel === n.id) cls.push('fx-sel')
    if (ne.length) cls.push('fx-err')
    if (running) cls.push('fx-running')
    if (pending && (pending.from === n.id || pending.to === n.id)) cls.push('fx-armed-node')
    const tip = ne.length ? ne.map((e) => e.message).join('\n') : m.label + ' · ' + n.id
    const modelTag = modelTagOf(n), metrics = metricsOf(n)
    // 类型标签用中文类型名替代原始 kind（如 start→开始），有细分类型时显示细分（python/GET/flow）。
    const typeTag = typeTagOf(n)
    const typeLabel = typeTag === n.kind ? m.label : typeTag
    return `<div class="${cls.join(' ')}" data-node="${esc(n.id)}" style="left:${p.x}px;top:${p.y}px" title="${esc(tip)}">
      ${m.noIn ? '' : `<span class="fx-port fx-in ${pending?.to === n.id ? 'fx-armed' : ''}" data-port="in" data-node="${esc(n.id)}" title="输入端口：点击连线"></span>`}
      <div class="fx-card">
        <div class="fx-nhead">
          <span class="fx-node-icon">${icon(m.icon)}</span>
          <b class="grow fx-ellipsis">${esc(n.title || m.label)}</b>
          ${st ? `<span class="fx-node-status ${st.cls}">${icon(st.icon)}<span>${esc(st.text)}</span></span>` : ''}
          <button type="button" class="fx-ndel" data-a="fc-del" data-v="${esc(n.id)}" title="删除节点" aria-label="删除节点 ${esc(n.title || m.label)}">${icon('x')}</button>
        </div>
        <div class="fx-tags"><span class="fx-tag">${esc(typeLabel)}</span>${modelTag ? `<span class="fx-tag fx-tag-model">${esc(modelTag)}</span>` : ''}</div>
        <div class="fx-nsum">${esc(summaryOf(n))}</div>
        <div class="fx-nfoot">
          <span class="fx-nstat">${ne.length ? `<span class="fx-st-bad">${icon('triangle-alert')}${ne.length} 个问题</span>` : metrics ? `<span class="fx-metrics">${esc(metrics)}</span>` : ''}</span>
          <div class="fx-actions">
            <button type="button" class="fx-nodeact" data-a="fc-node-open" data-v="${esc(n.id)}" title="展开节点属性" aria-label="展开节点属性">${icon('maximize-2')}</button>
            <button type="button" class="fx-nodeact" data-a="fc-node-run" data-v="${esc(n.id)}" title="单跑此节点" aria-label="单跑此节点">${icon('play')}<span class="fx-act-label">单跑</span></button>
            <button type="button" class="fx-nodeact" data-a="fc-node-resume" data-v="${esc(n.id)}" title="继续等待或中断的运行" aria-label="续跑">${icon('rotate-cw')}<span class="fx-act-label">续跑</span></button>
          </div>
        </div>
      </div>
      ${m.noOut ? '' : `<span class="fx-port fx-out ${pending?.from === n.id ? 'fx-armed' : ''}" data-port="out" data-node="${esc(n.id)}" title="输出端口：点击后再点目标输入端口"></span>`}
    </div>`
  }
  function renderWorld() {
    const world = q('.fx-world')
    world.querySelectorAll('.fx-node').forEach((el) => el.remove())
    world.insertAdjacentHTML('beforeend', wf.nodes.map(nodeHtml).join(''))
    renderEdges()
    renderMinimap()
    const empty = q('.fx-empty')
    if (empty) empty.hidden = wf.nodes.length > 0
    icons(world)
  }
  function updateNode(id) {
    const el = q(`.fx-node[data-node="${CSS.escape(id)}"]`)
    const n = nodeById(id)
    if (!el || !n) return
    const p = posOf(id)
    el.style.left = p.x + 'px'
    el.style.top = p.y + 'px'
    el.outerHTML = nodeHtml(n)
    icons(q('.fx-world'))
    renderMinimap()
  }
  function renderStatusBadges() { for (const n of wf.nodes) updateNode(n.id); renderEdges(); renderMinimap() }
  function edgeD(e, i = 0) {
    const a = posOf(e.from), b = posOf(e.to)
    const x1 = a.x + NW, y1 = a.y + NH / 2, x2 = b.x, y2 = b.y + NH / 2
    if (x2 < x1 + 40) {
      const bend = Math.max(90, NH * 0.9 + i * 10)
      return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
    }
    const dx = Math.max(30, Math.min(180, Math.abs(x2 - x1) * 0.35))
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
  }
  function edgeKind(e) {
    if (e.kind && e.kind !== 'normal') return e.kind
    const source = nodeById(e.from)
    if (source && ['loop', 'while', 'for', 'foreach'].includes(source.kind)) return 'loop'
    if (source?.branches) return 'branch'
    return ''
  }
  function edgeState(e) {
    if (runErrNode && (runErrNode === e.from || runErrNode === e.to)) return 'bad'
    if (running) return 'run'
    const fromDone = !!runInfo?.scope?.nodes?.[e.from]
    const toDone = !!runInfo?.scope?.nodes?.[e.to]
    return fromDone && toDone ? 'ok' : ''
  }
  function renderEdges() {
    const g = q('.fx-eg')
    if (!g) return
    g.innerHTML = wf.edges.map((e, i) => {
      const d = edgeD(e, i), state = edgeState(e), kind = edgeKind(e)
      const marker = state === 'ok' ? 'fx-arrow-ok' : state === 'run' ? 'fx-arrow-run' : state === 'bad' ? 'fx-arrow-bad' : 'fx-arrow'
      const a = posOf(e.from), b = posOf(e.to)
      const lx = (a.x + NW + b.x) / 2, ly = (a.y + b.y + NH) / 2
      const label = kind ? `<g class="fx-edge-label" transform="translate(${lx},${ly})"><rect x="-24" y="-9" width="48" height="18" rx="9"/><text text-anchor="middle" dominant-baseline="central">${kind === 'loop' ? '循环' : '分支'}</text></g>` : ''
      return `<g class="fx-edge ${state ? 'fx-edge-' + state : ''} ${kind ? 'fx-edge-' + kind : ''}"><path class="fx-evis" d="${d}" marker-end="url(#${marker})"/><path class="fx-ehit" data-edge="${i}" d="${d}"><title>点击断开 ${esc(e.from)} → ${esc(e.to)}</title></path>${label}</g>`
    }).join('')
  }
  let minimapTransform = null
  function renderMinimap() {
    const box = q('.fx-minimap svg'), stage = q('.fx-stage')
    // ResizeObserver 可能在工作流赋值前触发：wf 为空时直接返回。
    if (!box || !stage || !wf) return
    if (!wf.nodes.length) { box.innerHTML = ''; minimapTransform = null; return }
    const minX = Math.min(...wf.nodes.map((n) => posOf(n.id).x)) - 50
    const minY = Math.min(...wf.nodes.map((n) => posOf(n.id).y)) - 50
    const maxX = Math.max(...wf.nodes.map((n) => posOf(n.id).x + NW)) + 50
    const maxY = Math.max(...wf.nodes.map((n) => posOf(n.id).y + NH)) + 50
    const scale = Math.min(MINI_W / Math.max(maxX - minX, 1), MINI_H / Math.max(maxY - minY, 1))
    const ox = (MINI_W - (maxX - minX) * scale) / 2, oy = (MINI_H - (maxY - minY) * scale) / 2
    minimapTransform = { minX, minY, scale, ox, oy }
    const sw = stage.clientWidth, sh = stage.clientHeight
    let viewport = ''
    // 对话框尚未显示时舞台尺寸为 0，此时不画视口框；showModal 后的 rAF/ResizeObserver 会补画。
    if (sw > 0 && sh > 0) {
      const vx = -view.x / view.z, vy = -view.y / view.z, vw = sw / view.z, vh = sh / view.z
      const rx = Math.max(0, Math.min(MINI_W, ox + (vx - minX) * scale))
      const ry = Math.max(0, Math.min(MINI_H, oy + (vy - minY) * scale))
      const rw = Math.max(0, Math.min(MINI_W - rx, vw * scale)), rh = Math.max(0, Math.min(MINI_H - ry, vh * scale))
      viewport = `<rect class="fx-mini-viewport" x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="2"/>`
    }
    box.innerHTML = wf.nodes.map((n) => {
      const p = posOf(n.id), x = ox + (p.x - minX) * scale, y = oy + (p.y - minY) * scale
      return `<rect class="fx-mini-node ${sel === n.id ? 'fx-sel' : ''}" x="${x}" y="${y}" width="${Math.max(3, NW * scale)}" height="${Math.max(2, NH * scale)}" rx="1.5"/>`
    }).join('') + viewport
  }
  function scheduleEdges() {
    if (edgeFrame) return
    edgeFrame = requestAnimationFrame(() => { edgeFrame = 0; renderEdges(); renderMinimap() })
  }

  // —— 参数面板 ——
  function fieldHtml(fd, val) {
    const v = val === undefined ? '' : fd.type === 'json' || fd.type === 'num' ? (typeof val === 'string' ? val : JSON.stringify(val)) : String(val)
    const head = `<label>${esc(fd.label)}<small>${esc(fd.key)}</small></label>`
    if (fd.type === 'sel') {
      return head + `<select data-fkey="${esc(fd.key)}">` + fd.opts.map(([ov, ot]) => `<option value="${esc(ov)}"${String(val ?? fd.opts[0][0]) === ov ? ' selected' : ''}>${esc(ot)}</option>`).join('') + '</select>'
    }
    if (fd.type === 'num') return head + `<input type="number" data-fkey="${esc(fd.key)}" value="${esc(v)}" placeholder="${esc(fd.ph || '')}">`
    if (fd.type === 'area' || fd.type === 'json') return head + `<textarea rows="${fd.rows || 3}" class="${fd.type === 'json' ? 'fx-code' : ''}" data-fkey="${esc(fd.key)}" placeholder="${esc(fd.ph || '')}" spellcheck="false">${esc(v)}</textarea>`
    if (fd.type === 'code') return head + `<textarea rows="${fd.rows || 8}" class="fx-code fx-codeblock" data-fkey="${esc(fd.key)}" spellcheck="false" placeholder="def main(inputs):&#10;    return {&quot;ok&quot;: True}">${esc(v)}</textarea>`
    const list = fd.key === 'workflow' ? ' list="fx-flowids"' : ''
    return head + `<input type="text" data-fkey="${esc(fd.key)}" value="${esc(v)}" placeholder="${esc(fd.ph || '')}"${list} spellcheck="false">`
  }
  function childRow(c, i, scope) {
    const opts = LEAF_KINDS.map((k) => `<option value="${esc(k)}"${c.kind === k ? ' selected' : ''}>${esc(metaOf(k).label)}</option>`).join('')
    const extra = LEAF_KINDS.includes(c.kind) ? '' : `<option value="${esc(c.kind)}" selected>${esc(c.kind)}</option>`
    return `<div class="fx-child" data-i="${i}" data-scope="${esc(scope)}">
      <div class="fx-childhead">
        <select data-cf="kind" title="子节点类型">${opts}${extra}</select>
        <span class="fx-cid grow fx-ellipsis" title="${esc(c.id)}">${esc(c.id)}</span>
        <button type="button" class="icon" data-a="fc-child-up" data-v="${esc(scope)}|${i}" title="上移"${i === 0 ? ' disabled' : ''}>${icon('chevron-up')}</button>
        <button type="button" class="icon" data-a="fc-child-down" data-v="${esc(scope)}|${i}" title="下移">${icon('chevron-down')}</button>
        <button type="button" class="icon" data-a="fc-child-del" data-v="${esc(scope)}|${i}" title="删除子节点">${icon('trash-2')}</button>
      </div>
      <textarea rows="2" class="fx-code" data-cf="params" spellcheck="false" placeholder='{"value": "{{loop.item}}"}'>${esc(pretty(c.params || {}))}</textarea>
    </div>`
  }
  function nestList(n, scope, title) {
    const sub = scope === 'body' ? n.body : n.branches?.[scope.slice(2)]
    const nodes = sub?.nodes || []
    return `<div class="fx-nest">
      <h4>${esc(title)}<small>顺序串联执行</small></h4>
      ${nodes.map((c, i) => childRow(c, i, scope)).join('') || '<p class="hint">暂无子节点</p>'}
      <button type="button" class="outline fx-wide" data-a="fc-child-add" data-v="${esc(scope)}">${icon('plus')}添加子节点</button>
    </div>`
  }
  function nestedHtml(n) {
    const m = metaOf(n.kind)
    let html = ''
    if (m.body) html += nestList(n, 'body', '循环体')
    if (m.branches === 'fixed') {
      html += nestList(n, 'b:then', '满足分支') + nestList(n, 'b:else', '不满足分支')
    }
    if (m.branches === 'dynamic') {
      for (const key of Object.keys(n.branches || {})) {
        html += `<div class="fx-nestwrap">${nestList(n, 'b:' + key, '分支 · ' + key)}<button type="button" class="icon fx-casedel" data-a="fc-case-del" data-v="${esc(key)}" title="删除分支 ${esc(key)}">${icon('trash-2')}</button></div>`
      }
      html += `<div class="fx-addcase"><input type="text" data-newcase placeholder="${esc(m.addLabel || '新分支键')}" spellcheck="false"><button type="button" class="outline" data-a="fc-case-add">${icon('plus')}添加</button></div>`
    }
    return html
  }
  function inputHtml(n) {
    const incoming = wf.edges.filter((e) => e.to === n.id)
    const cards = incoming.map((e) => {
      const source = nodeById(e.from)
      if (!source) return ''
      const out = runInfo?.scope?.nodes?.[source.id]?.outputs
      return `<div class="fx-propcard"><b>${esc(source.title || metaOf(source.kind).label)}</b><code>${esc(source.id)}</code><pre class="fx-pre">${esc(out ? cut(pretty(out), 2000) : '运行后显示上游输出')}</pre></div>`
    }).join('')
    return `<p class="hint">上游输入与引用</p>${cards || '<p class="hint">暂无上游节点。</p>'}<p class="hint">使用 <code>{{nodes.节点ID.outputs.字段}}</code> 引用上游输出。</p>`
  }
  function outputHtml(n) {
    const out = runInfo?.scope?.nodes?.[n.id]?.outputs
    return `<p class="hint">节点输出</p><pre class="fx-pre">${esc(out ? cut(pretty(out), 8000) : '尚未运行；运行后在此查看输出。')}</pre>`
  }
  function testHtml(n) {
    const debug = runInfo?.debugId === n.id ? runInfo : null
    return `<p class="hint">使用当前参数单跑此节点，不执行下游。</p><button type="button" class="primary fx-wide" data-a="fc-node-run" data-v="${esc(n.id)}">${icon('play')}单跑此节点</button>${debug ? `<p class="hint">最近调试 · ${debug.ms} ms</p><pre class="fx-pre">${esc(cut(pretty(debug.outputs), 8000))}</pre>` : ''}`
  }
  function configHtml(n, m) {
    const advFields = (m.adv || []).map((fd) => fieldHtml(fd, n.params?.[fd.key])).join('')
    const generic = m.generic ? `<p class="hint">${esc(pluginCaps.find((c) => c.id === n.kind)?.description || m.hint)}</p>` : ''
    return `${m.hint && !m.generic ? `<p class="hint">${esc(m.hint)}</p>` : generic}
      <label>显示名<small>title</small></label>
      <input type="text" data-fkey="__title" value="${esc(n.title || '')}" placeholder="${esc(m.label)}">
      ${m.fields.map((fd) => fieldHtml(fd, n.params?.[fd.key])).join('')}
      ${nestedHtml(n)}
      <details class="fx-adv">
        <summary>${icon('chevron-right')}高级</summary>
        ${advFields}
        <label>完整参数 JSON<small>params</small></label>
        <textarea rows="6" class="fx-code" data-fulljson spellcheck="false">${esc(pretty(n.params || {}))}</textarea>
        <button type="button" class="outline fx-wide" data-a="fc-applyjson">${icon('braces')}应用 JSON</button>
      </details>`
  }
  function renderProps(keepScroll) {
    const box = q('.fx-propsinner')
    if (!box) return
    const scroll = keepScroll ? box.scrollTop : 0
    const n = sel ? nodeById(sel) : null
    if (!n) {
      // 未选中节点时只保留简短帮助（选中后才展开属性编辑与加宽）。
      box.innerHTML = `<div class="fx-pad">
        <h3>${icon('workflow')}工作流</h3>
        <p class="hint">点选节点编辑参数；选中后可加宽本栏。节点 ${wf.nodes.length} · 连线 ${wf.edges.length} · v${esc(wf.version || 1)}</p>
      </div>`
      icons(box)
      applyPanels()
      return
    }
    const m = metaOf(n.kind)
    const tabs = [['input', '输入'], ['config', '配置'], ['output', '输出'], ['test', '测试']]
    const tabHtml = tabs.map(([key, label]) => `<button type="button" class="${propsTab === key ? 'active' : ''}" data-a="fc-prop-tab" data-v="${key}">${label}</button>`).join('')
    const body = propsTab === 'input' ? inputHtml(n) : propsTab === 'output' ? outputHtml(n) : propsTab === 'test' ? testHtml(n) : configHtml(n, m)
    box.innerHTML = `<div class="fx-pad">
      <h3>${icon(m.icon)}${esc(m.label)}<small class="grow"></small><button type="button" class="icon" data-a="fc-del" data-v="${esc(n.id)}" title="删除节点">${icon('trash-2')}</button></h3>
      <p class="hint fx-idrow" title="${esc(n.id)}">ID <code>${esc(n.id)}</code></p>
      <div class="fx-proptabs" role="tablist">${tabHtml}</div>
      <div class="fx-propsbody">${body}</div>
      <datalist id="fx-flowids">${flowIds.map((fid) => `<option value="${esc(fid)}">`).join('')}</datalist>
    </div>`
    icons(box)
    box.scrollTop = scroll
    applyPanels()
  }
  // 字段写回：json 宽松解析；对象类字段拒绝非对象非表达式。
  const OBJ_KEYS = new Set(['inputs', 'headers', 'body', 'config', 'params'])
  function applyField(n, key, raw, el) {
    if (key === '__title') {
      pushUndo()
      const t = String(raw).trim()
      if (t) n.title = t; else delete n.title
      updateNode(n.id)
      markDirty()
      return
    }
    const fd = [...(metaOf(n.kind).fields || []), ...(metaOf(n.kind).adv || [])].find((x) => x.key === key)
    let val
    if (fd?.type === 'num') {
      val = String(raw).trim() === '' ? undefined : Number(raw)
      if (val !== undefined && !Number.isFinite(val)) { notify('请输入数字（已保留输入，未写回）'); return }
    } else if (fd?.type === 'json' || OBJ_KEYS.has(key)) {
      val = parseLenient(raw)
      if (OBJ_KEYS.has(key) && val !== undefined && (typeof val !== 'object' || val === null) && !isExpr(val)) {
        // 保留用户输入，不静默还原；保存时会被拦截并提示，避免未提交 JSON 丢失。
        notify(key + ' 需要 JSON 对象或 {{表达式}}（已保留输入，未写回）')
        return
      }
    } else val = String(raw)
    pushUndo()
    n.params ??= {}
    if (val === undefined || val === '') delete n.params[key]
    else n.params[key] = val
    updateNode(n.id)
    markDirty()
  }

  // —— 审批队列 ——
  function setApprovalItems(items, runId) {
    approvalQueue.replace(items, runId)
    humanReq = approvalQueue.current
  }
  function clearApprovals() { humanBusy = false; setApprovalItems([]) }
  async function syncApprovalQueue(runId) {
    if (!runId) return
    try {
      const run = await api('flow_run_get', { runId })
      if (!run) return
      const items = run.waitingAll?.length ? run.waitingAll : run.waiting ? [run.waiting] : []
      setApprovalItems(items, runId)
      // 由其它入口（API/其它标签页）触发的终态也要如实展示：拒绝/取消/失败不显示为已完成。
      if (run.status === 'rejected') { runOutcome = 'rejected'; runRejectedNode = run.rejectedNode?.nodeId || runRejectedNode; runError = run.error || runError }
      else if (run.status === 'cancelled') { runOutcome = 'cancelled' }
      else if (run.status === 'failed') { runOutcome = 'failed'; runError = run.error || runError || '运行失败' }
      else if (run.status === 'completed' && !running && !runInfo) { runOutcome = 'completed' }
    } catch {}
  }
  // 打开画布时同步该工作流当前等待人工的运行（重启/重开画布后仍可审批）。
  async function syncWaitingForWorkflow() {
    try {
      const runs = (await api('flow_run_list')) || []
      const owner = wf?.id
      if (!dlg?.open || !wf || wf.id !== owner) return
      const w = runs.find((r) => (r.workflowId || r.workflow?.id) === owner && r.status === 'waiting')
      if (!w) return
      const items = w.waitingAll?.length ? w.waitingAll : w.waiting ? [w.waiting] : []
      if (!items.length) return
      setApprovalItems(items, w.runId)
      bottomOpen = true
      renderBottom()
      renderStatusBadges()
      notify('有等待人工确认的运行')
    } catch {}
  }

  // —— 底部面板 ——
  const TABS = [['rec', '执行记录'], ['io', '输入输出'], ['log', '日志'], ['err', '错误'], ['art', '产物']]
  function runSummaryHtml() {
    if (!running && !runInfo && !runOutcome) return ''
    const r = runInfo || {}
    const state = running ? 'run' : runOutcome === 'rejected' ? 'rejected' : runOutcome === 'cancelled' ? 'cancelled' : (runOutcome === 'failed' || runError) ? 'bad' : 'ok'
    const label = { run: '运行中', rejected: '已拒绝', cancelled: '已取消', bad: '运行失败', ok: '已完成' }[state]
    const stateIcon = { run: 'loader-circle', rejected: 'circle-x', cancelled: 'circle-slash', bad: 'circle-alert', ok: 'circle-check' }[state]
    const usage = r.usage || r.state?.usage || {}
    const tokens = usage.total_tokens ?? usage.totalTokens
    const cost = usage.cost
    const outcomeNote = state === 'rejected'
      ? '拒绝后已终止' + (runRejectedNode ? '（节点 ' + esc(runRejectedNode) + '）' : '') + '，不可恢复'
      : state === 'cancelled' ? '运行已取消，不视为完成' : ''
    return `<div class="fx-runsummary">
      <span class="fx-runstate fx-st-${state}" data-run-outcome="${state}">${icon(stateIcon)}${label}</span>
      ${outcomeNote ? `<span class="fx-outcome-note">${esc(outcomeNote)}</span>` : ''}
      ${r.ms != null ? `<span>耗时 ${r.ms} ms</span>` : ''}
      ${r.state?.executions != null ? `<span>执行 ${r.state.executions} 次</span>` : ''}
      ${r.env ? `<span>${esc(envLabel(r.env))}</span>` : ''}
      ${tokens != null ? `<span>${tokens} tok</span>` : ''}
      ${cost != null ? `<span>$${cost}</span>` : ''}
      <span class="grow"></span>
      ${running ? `<button type="button" class="outline fx-stopbtn" data-a="fc-stop" title="${stopState === 'pending' ? '已请求停止，等待运行引擎结束确认（尚未停止）' : '停止本次运行（按 runId 精确取消）'}" ${stopState === 'pending' ? 'disabled aria-busy="true"' : ''}>${stopState === 'pending' ? icon('loader-circle') + '正在停止…' : icon('square') + '停止'}</button>` : ''}
      ${!running ? `<button type="button" class="outline" data-a="fc-run">${icon('rotate-cw')}重跑</button>` : ''}
      ${collectResources().length ? `<button type="button" class="outline" data-a="fc-tab" data-v="art">${icon('package')}查看产物</button>` : ''}
    </div>`
  }
  function renderBottom() {
    const box = q('.fx-bottom')
    box.classList.toggle('fx-closed', !bottomOpen)
    const counts = { err: errs.length + (runError ? 1 : 0), log: logs.length, art: collectResources().length }
    const tabs = TABS.map(([k, t]) => `<button type="button" class="fx-tab${activeTab === k ? ' active' : ''}" data-a="fc-tab" data-v="${k}">${esc(t)}<small data-tabcount="${k}">${counts[k] || ''}</small></button>`).join('')
    box.innerHTML = `<div class="fx-bottomhead">${tabs}<span class="grow"></span>${running ? `<span class="fx-st-run">${icon('loader-circle')}运行中</span>` : ''}<button type="button" class="icon" data-a="fc-bottom-toggle" title="${bottomOpen ? '收起' : '展开'}底部面板">${icon(bottomOpen ? 'chevron-down' : 'chevron-up')}</button></div>
      ${humanReq ? humanHtml() : ''}
      ${runSummaryHtml()}
      <div class="fx-bottombody" ${bottomOpen ? '' : 'hidden'}>${bottomContent()}</div>`
    icons(box)
    if (bottomOpen && activeTab === 'log') { const l = q('.fx-loglist'); if (l) l.scrollTop = l.scrollHeight }
  }
  // 拒绝后果只读取审批载荷携带的实际策略（E 后端计算）；缺失时保持中性文案，不自行推断。
  function rejectPolicyOf(item) {
    if (!item) return ''
    if (item.rejectStops === true) return 'stop'
    if (item.rejectStops === false) return 'continue'
    const onReject = item.onReject || item.rejectPolicy || item.policy?.onReject
    if (onReject === 'stop') return 'stop'
    if (onReject === 'continue') return 'continue'
    return ''
  }
  function rejectConsequenceText(item) {
    const policy = rejectPolicyOf(item)
    if (policy === 'stop') return '拒绝后：终止本次运行，后续节点不执行，该运行不可恢复。'
    if (policy === 'continue') return '拒绝后：作为决策值继续执行后续节点（如 if 分支走 else）。'
    return '拒绝后的影响由工作流定义决定。'
  }
  function humanHtml() {
    const total = approvalQueue.length
    const rest = approvalQueue.items.slice(1)
    const restText = rest.length ? ` · 队列剩余 ${rest.length} 项：${rest.map((x) => (x.prompt ? x.prompt + '（' + x.nodeId + '）' : x.nodeId)).join('、')}` : ''
    const consequence = rejectConsequenceText(humanReq)
    const rejectTitle = consequence
    return `<div class="fx-human">${icon('shield-alert')}<div class="grow"><b>需要人工确认${total > 1 ? ` · 待审批 ${total} 项` : ''}</b><p title="${esc(restText)}">${esc(humanReq.prompt || '请确认是否继续')}（节点 ${esc(humanReq.nodeId)}）${esc(cut(restText, 160))}</p><p class="fx-human-consequence">${esc(consequence)}</p></div>
      <button type="button" class="primary" data-a="fc-human-ok" ${humanBusy ? 'disabled' : ''}>${icon('check')}批准</button>
      <button type="button" class="outline" data-a="fc-human-no" title="${esc(rejectTitle)}" ${humanBusy ? 'disabled' : ''}>${icon('x')}拒绝</button></div>`
  }
  function bottomContent() {
    if (activeTab === 'rec') return recordsHtml()
    if (activeTab === 'io') return ioHtml()
    if (activeTab === 'log') return `<div class="fx-loglist">${logs.map(logRow).join('') || '<p class="hint fx-pad">暂无日志</p>'}</div>`
    if (activeTab === 'err') return errorsHtml()
    return artifactsHtml()
  }
  function recordsHtml() {
    if (running && !runInfo) return `<div class="fx-pad fx-st-run">${icon('loader-circle')}正在运行…人工节点会在上方出现批准提示。</div>`
    if (!runInfo && runOutcome === 'rejected') return `<div class="fx-pad fx-st-rejected">${icon('circle-x')}运行已被拒绝${runRejectedNode ? '（节点 ' + esc(runRejectedNode) + '）' : ''}：后续节点未执行，该运行不可恢复。</div>`
    if (!runInfo && runOutcome === 'cancelled') return `<div class="fx-pad fx-st-cancel">${icon('circle-slash')}运行已取消：不视为完成；可重新运行或从恢复列表选择可恢复的运行。</div>`
    if (!runInfo && runOutcome === 'failed') return `<div class="fx-pad fx-st-bad">${icon('circle-alert')}运行失败：${esc(runError || '未知错误')}</div>`
    if (!runInfo) return '<p class="hint fx-pad">尚未运行。点顶部「运行」执行整个工作流，或选中节点后「调试」单节点。</p>'
    const r = runInfo
    const scopeNodes = r.scope?.nodes || {}
    const rows = wf.nodes.map((n) => {
      const done = r.debugId ? r.debugId === n.id : Object.hasOwn(scopeNodes, n.id)
      if (r.debugId && !done) return ''
      const out = done ? cut(jstr(scopeNodes[n.id]?.outputs), 110) : ''
      return `<button type="button" class="fx-recrow" data-a="fc-locate" data-v="${esc(n.id)}">
        <span class="${done ? 'fx-st-ok' : 'fx-st-idle'}">${icon(done ? 'circle-check' : 'minus-circle')}${done ? '已通过' : '未执行'}</span>
        <b>${esc(n.title || metaOf(n.kind).label)}</b><small>${esc(n.id)}</small>
        <span class="grow fx-ellipsis fx-recout">${esc(out)}</span></button>`
    }).join('')
    return `<div class="fx-pad">
      <p class="hint">${r.debugId ? '调试节点 ' + esc(r.debugId) + ' · ' : ''}运行 <code>${esc(r.runId || '')}</code> · 耗时 ${r.ms} ms · 执行 ${esc(r.state?.executions ?? '?')} 次 · 环境 ${esc(envLabel(r.env))}</p>
      ${rows || '<p class="hint">无节点</p>'}
      <p class="hint">最终输出</p><pre class="fx-pre">${esc(cut(pretty(r.outputs), 4000))}</pre>
    </div>`
  }
  function ioHtml() {
    if (!runInfo) return '<p class="hint fx-pad">运行后此处展示输入 / 输出。</p>'
    const selOut = sel && runInfo.scope?.nodes?.[sel]
    return `<div class="fx-pad">
      <p class="hint">运行输入 params</p><pre class="fx-pre">${esc(cut(pretty(runInfo.params), 20000))}</pre>
      <p class="hint">最终输出 outputs</p><pre class="fx-pre">${esc(cut(pretty(runInfo.outputs), 20000))}</pre>
      ${sel ? `<p class="hint">选中节点 ${esc(sel)} 输出</p><pre class="fx-pre">${esc(selOut ? cut(pretty(selOut.outputs), 20000) : '（本次未执行）')}</pre>` : ''}
    </div>`
  }
  function errorsHtml() {
    const rows = errs.map((e) => `<button type="button" class="fx-errrow" data-a="fc-locate" data-v="${esc(e.node || '')}">${icon('triangle-alert')}<span>${e.node ? esc(e.node) + ' · ' : ''}${esc(e.message)}</span></button>`).join('')
    return `<div class="fx-pad">
      ${runError ? `<div class="fx-errrow fx-bad-text">${icon('circle-alert')}<span>运行失败：${esc(runError)}</span></div>` : ''}
      ${rows || (runError ? '' : '<p class="hint">暂无错误。点顶部「验证」检查连线与结构。</p>')}
      <button type="button" class="outline" data-a="fc-validate">${icon('shield-check')}重新验证</button>
    </div>`
  }
  function collectResources() {
    if (!runInfo) return []
    const found = new Map(), seen = new Set()
    const walk = (v, d) => {
      if (!v || typeof v !== 'object' || d > 6 || seen.has(v)) return
      seen.add(v)
      if (typeof v.id === 'string' && v.id.startsWith('res-') && v.mimeType) { found.set(v.id, v); return }
      for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, d + 1)
    }
    walk(runInfo.scope?.nodes, 0)
    walk(runInfo.outputs, 0)
    return [...found.values()]
  }
  function b64Bytes(data) {
    const bin = atob(data)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return bytes
  }
  // ── 画布内图片预览（仅图片资源；非图片资源保持既有行为）─────────────────────
  const FLOW_BITMAP = /^image\/(png|jpeg|jpg|gif|webp|bmp)$/i
  const flowBitmap = (mime) => FLOW_BITMAP.test(String(mime || ''))
  const flowOwner = () => (typeof id !== 'undefined' ? id : '')
  // 首次启动即取得真实 runId（随 flow_run/flow_debug 传入；后端按客户端 runId 建运行记录，停止时按它精确取消）。
  const newRunId = () => 'fr-' + (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10))
  function flowImgDescriptor(r) {
    // 不绕过大小限制：仅复用未截断的缓存；否则交给 ImageViewer.resolve 走 resource_read(8MB)，截断即提示下载。
    const cached = resCache.get(r.id)
    const useCache = cached && !cached.truncated && cached.data
    return {
      source: 'resource', id: r.id, resource: r, name: r.name || r.id, mimeType: r.mimeType, size: r.size,
      environmentId: r.environmentId || r.envId || null, alt: r.name || r.id,
      ...(useCache ? { dataUri: 'data:' + r.mimeType + ';base64,' + cached.data } : {}),
    }
  }
  function imageViewHtml(payload) {
    const st = window.ImageViewer?.getState?.(payload)
    const d = window.ImageViewer?.descriptorOf?.(payload) || st?.current || {}
    const count = st?.images?.length || 1
    const idx = (st?.index ?? 0) + 1
    const name = d.name || '图片'
    return `<header class="fx-imgview-bar">
        <button type="button" class="btn outline fx-imgview-back" data-a="fc-imgview-close" title="返回画布（Esc）" aria-label="返回画布">${icon('arrow-left')}<span>返回画布</span></button>
        <div class="fx-imgview-title"><b class="fx-ellipsis">${esc(name)}</b><small class="fx-ellipsis">${esc([d.mimeType, count > 1 ? '第 ' + idx + ' / ' + count + ' 张' : '', '运行资源'].filter(Boolean).join(' · '))}</small></div>
        <div class="fx-imgview-actions">
          <button type="button" class="icon" data-a="fc-imgview-copy" title="复制图片" aria-label="复制图片">${icon('image')}</button>
          <button type="button" class="icon" data-a="fc-imgview-chat" title="添加到对话（作为图片附件）" aria-label="添加到对话（作为图片附件）">${icon('message-square-plus')}</button>
          <button type="button" class="icon" data-a="fc-imgview-download" title="下载" aria-label="下载">${icon('download')}</button>
          <button type="button" class="icon" data-a="fc-imgview-close" title="返回画布" aria-label="关闭图片预览">${icon('x')}</button>
        </div>
      </header>
      <div class="fx-imgview-body">${typeof window.ImageViewer?.renderHtml === 'function' ? window.ImageViewer.renderHtml(payload) : '<p class="hint fx-pad">图片查看器未加载</p>'}</div>`
  }
  function renderImageView() {
    const el = q('.fx-imgview')
    if (!el || !imgView) return
    el.innerHTML = imageViewHtml(imgView)
    localIcons(el)
    window.ImageViewer?.bind?.(el, imgView, { onRefresh: renderImageView })
    // 已解析的资源回填 resCache：返回画布后产物列表可直接显示该图（与既有「查看后显示内联预览」一致）。
    const d = window.ImageViewer?.descriptorOf?.(imgView)
    if (d?.id && d.dataUri && d.dataUri.startsWith('data:') && !resCache.has(d.id)) {
      const comma = d.dataUri.indexOf(',')
      if (comma > 0) {
        resCache.set(d.id, { data: d.dataUri.slice(comma + 1), truncated: false, mime: d.mimeType })
        if (bottomOpen && activeTab === 'art') renderBottom()
      }
    }
  }
  function closeImageView({ restoreFocus = true } = {}) {
    const payload = imgView
    imgView = null
    if (payload) { try { window.ImageViewer?.release?.(payload) } catch {} }
    const el = q('.fx-imgview')
    if (el) { el.hidden = true; el.innerHTML = '' }
    let target = imgViewReturnFocus
    imgViewReturnFocus = null
    // 打开预览后产物列表可能重绘（缓存回填）：原触发按钮脱离文档时按资源 id 重新定位。
    if ((!target || !target.isConnected) && imgViewReturnId) {
      try { target = q('.fx-resrow [data-a="fc-res-view"][data-v="' + imgViewReturnId.replace(/"/g, '') + '"]') || q('.fx-tab[data-v="art"]') } catch {}
    }
    imgViewReturnId = ''
    if (restoreFocus && target && target.isConnected && typeof target.focus === 'function') target.focus({ preventScroll: true })
  }
  function openImageView(resourceId, trigger) {
    if (!runInfo) { notify('运行资源属于本次运行实例，请先运行工作流'); return }
    const all = collectResources().filter((x) => flowBitmap(x.mimeType))
    openImageViewList(all, all.findIndex((x) => x.id === resourceId), trigger)
  }
  // 通用图片预览入口：all 为资源 meta 列表（当前运行产物或历史运行产物），index 为选中项。
  function openImageViewList(all, index, trigger) {
    if (!Array.isArray(all) || index < 0 || !all[index]) { notify('资源已不在本次运行产物中'); return }
    if (typeof window.ImageViewer?.renderHtml !== 'function' || typeof window.ImageViewer?.bind !== 'function') { notify('图片查看器未加载'); return }
    // 只收起画布内浮层（菜单/提示）；不关闭对话框、不重绘画布，保留编辑与运行上下文。
    q('.fx-menu').hidden = true
    let el = q('.fx-imgview')
    if (!el) {
      el = document.createElement('div')
      el.className = 'fx-imgview'
      el.hidden = true
      el.setAttribute('role', 'region')
      el.setAttribute('aria-label', '运行图片预览')
      dlg.appendChild(el)
    }
    imgViewReturnFocus = trigger || document.activeElement
    imgViewReturnId = all[index].id
    imgView = { images: all.map(flowImgDescriptor), index, ownerSessionId: flowOwner(), title: all[index].name || all[index].id }
    el.hidden = false
    renderImageView()
    el.querySelector('[data-iv-viewport]')?.focus?.({ preventScroll: true })
  }

  // ── 历史运行只读查看（快照 + 产物）────────────────────────────────────────
  // 只读取 flow_run_get 的冻结记录与资源；不把快照载入当前画布，不触碰 wf/sel/undo/savedJson，不覆盖未保存编辑。
  function collectRunResources(run) {
    const found = new Map(), seen = new Set()
    const walk = (v, d) => {
      if (!v || typeof v !== 'object' || d > 6 || seen.has(v)) return
      seen.add(v)
      if (typeof v.id === 'string' && v.id.startsWith('res-') && v.mimeType) { found.set(v.id, v); return }
      for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, d + 1)
    }
    walk(run?.result, 0)
    walk(run?.state, 0)
    return [...found.values()]
  }
  const RUN_STATUS_LABELS = { waiting: '等待人工', ready: '待恢复', interrupted: '已中断', failed: '失败', rejected: '已拒绝', cancelled: '已取消', completed: '已完成', running: '运行中' }
  function histViewHtml() {
    if (!histView) return ''
    const { prior, resources } = histView
    const snap = prior.workflow || {}
    const nodes = Array.isArray(snap.nodes) ? snap.nodes : []
    const edges = Array.isArray(snap.edges) ? snap.edges : []
    const status = prior.status || ''
    const label = RUN_STATUS_LABELS[status] || status || '未知'
    const mySession = (typeof window.wyrmFlowContext === 'function' ? window.wyrmFlowContext() : null)?.sessionId || null
    const runSession = prior.sessionId ?? prior.owner ?? null
    const ownerNote = runSession ? (runSession === mySession ? '本会话运行' : '无会话运行（画布草稿）') : '无会话运行（画布草稿）'
    const time = (t) => (t ? new Date(t).toLocaleString() : '—')
    const nodeRows = nodes.map((n) => `<div class="fx-histnode"><span class="fx-histkind">${esc(n.kind || '')}</span><b class="fx-ellipsis">${esc(n.title || KINDS[n.kind]?.label || n.id || '')}</b><small class="fx-ellipsis">${esc(n.id || '')}</small></div>`).join('')
    const resRows = resources.map((r, i) => {
      const img = flowBitmap(r.mimeType)
      return `<div class="fx-histres"><div class="row">${icon(img ? 'image' : 'file')}<b class="grow fx-ellipsis">${esc(r.name || r.id)}</b><small>${esc(r.mimeType || '')}${r.size != null ? ' · ' + ((Number(r.size) || 0) / 1024).toFixed(1) + ' KB' : ''}</small></div><div class="row fx-histres-actions">${img ? `<button type="button" class="outline" data-a="fc-hist-res-view" data-v="${esc(r.id)}" title="只读查看该运行产物图片">${icon('eye')}查看</button>` : ''}<button type="button" class="outline" data-a="fc-hist-res-download" data-v="${esc(r.id)}" title="下载该运行产物">${icon('download')}下载</button></div></div>`
    }).join('')
    let outText = ''
    try { outText = prior.result != null ? JSON.stringify(prior.result, null, 2) : '' } catch { outText = '' }
    return `<header class="fx-histview-bar">
        <button type="button" class="btn outline fx-histview-back" data-a="fc-histclose" title="返回画布（Esc）" aria-label="返回画布">${icon('arrow-left')}<span>返回画布</span></button>
        <div class="fx-histview-title"><b class="fx-ellipsis">运行快照 · ${esc(prior.runId || histView.runId)}</b><small class="fx-ellipsis">${esc(label)} · ${esc(snap.name || prior.workflowId || '')}${snap.version ? ' · v' + esc(snap.version) : ''} · ${esc(ownerNote)}</small></div>
        <button type="button" class="icon" data-a="fc-histclose" title="返回画布" aria-label="关闭历史查看">${icon('x')}</button>
      </header>
      <div class="fx-histview-body" tabindex="-1">
        <p class="hint fx-histnote">${icon('info')}只读查看：展示该次运行的冻结快照与产物，不会把快照载入当前画布，也不会覆盖未保存的编辑。${status === 'cancelled' || status === 'rejected' || status === 'completed' ? '该运行已结束（' + esc(label) + '），仅可查看，不提供继续运行。' : '如需继续执行，请返回后在「恢复」中选择该运行。'}</p>
        <section class="fx-histsection"><h4>运行信息</h4>
          <dl class="fx-histmeta"><dt>运行 ID</dt><dd><code>${esc(prior.runId || histView.runId)}</code></dd><dt>状态</dt><dd>${esc(label)}</dd><dt>创建 / 更新</dt><dd>${esc(time(prior.createdAt))} / ${esc(time(prior.updatedAt))}</dd><dt>运行环境</dt><dd>${esc(envLabel(prior.environmentId || 'local'))}</dd><dt>归属</dt><dd>${esc(ownerNote)}</dd><dt>参数</dt><dd><code>${esc(cut(JSON.stringify(prior.params ?? {}), 400))}</code></dd></dl>
        </section>
        <section class="fx-histsection"><h4>工作流快照（${nodes.length} 个节点 · ${edges.length} 条连线）</h4>
          <div class="fx-histnodes">${nodeRows || '<p class="hint">快照中没有节点。</p>'}</div>
        </section>
        <section class="fx-histsection"><h4>产物与资源（${resources.length}）</h4>
          ${resRows ? `<div class="fx-histreslist">${resRows}</div>` : '<p class="hint">该次运行没有资源产物。</p>'}
          ${outText ? `<details class="fx-histout"><summary>输出摘要（只读）</summary><pre class="fx-pre">${esc(cut(outText, 4000))}</pre></details>` : ''}
        </section>
      </div>`
  }
  function renderHistoryView() {
    const el = q('.fx-histview')
    if (!el || !histView) return
    el.innerHTML = histViewHtml()
    localIcons(el)
  }
  function closeHistoryView({ restoreFocus = true } = {}) {
    const had = !!histView
    histView = null
    const el = q('.fx-histview')
    if (el) { el.hidden = true; el.innerHTML = '' }
    if (!had) return
    const target = histReturnFocus
    histReturnFocus = null
    if (restoreFocus) {
      // 触发按钮可能在已隐藏的恢复弹层里：只聚焦可见元素，否则回到顶栏「恢复」。
      const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0 && typeof el.focus === 'function'
      if (visible(target)) target.focus({ preventScroll: true })
      else if (visible(q('.fx-top [data-a="fc-recover"]'))) q('.fx-top [data-a="fc-recover"]').focus({ preventScroll: true })
    }
  }
  async function openHistoryView(runId, trigger) {
    if (!runId) return
    if (running) { notify('正在运行中，请先停止或等待完成再查看历史运行'); return }
    let prior = null
    try { prior = await api('flow_run_get', { runId }) } catch (e) { notify('读取运行记录失败：' + e.message); return }
    if (!prior) { notify('运行记录不存在'); return }
    // 归属校验：只查看本工作流的运行；跨会话仅在当前画布无会话（草稿）时按恢复列表同一规则只读查看。
    if ((prior.workflowId || prior.workflow?.id) !== wf.id) { notify('该运行不属于当前工作流'); return }
    const mySession = (typeof window.wyrmFlowContext === 'function' ? window.wyrmFlowContext() : null)?.sessionId || null
    const runSession = prior.sessionId ?? prior.owner ?? null
    if (mySession && runSession && runSession !== mySession) { notify('该运行属于其他会话，当前会话不能查看'); return }
    if (!dlg.open) return
    q('.fx-recoverpop').hidden = true
    q('.fx-menu').hidden = true
    closeImageView({ restoreFocus: false })
    let el = q('.fx-histview')
    if (!el) {
      el = document.createElement('div')
      el.className = 'fx-histview'
      el.hidden = true
      el.setAttribute('role', 'region')
      el.setAttribute('aria-label', '历史运行只读查看')
      dlg.appendChild(el)
    }
    histReturnFocus = trigger || null
    histView = { runId, prior, resources: collectRunResources(prior) }
    el.hidden = false
    renderHistoryView()
    el.querySelector('.fx-histview-body')?.focus?.({ preventScroll: true })
  }

  function artifactsHtml() {
    const list = collectResources()
    if (!list.length) {
      // 资源按运行实例（runId）归属；画布重开不恢复上一次运行的资源时明确说明限制。
      return runInfo
        ? '<p class="hint fx-pad fx-resnote">本次运行尚未产生资源（图片、文本等产物会在运行完成后出现在这里）。</p>'
        : '<p class="hint fx-pad fx-resnote">运行资源按运行实例（runId）归属：重开画布不会自动恢复上一次运行的资源；请重新运行工作流，或在会话的产物页查看历史产物。</p>'
    }
    return `<div class="fx-pad">${list.map((r) => {
      const mime = r.mimeType || ''
      const kindIcon = mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'volume-2' : mime.startsWith('video/') ? 'video' : attIsText(r) ? 'file-text' : 'file'
      const cached = resCache.get(r.id)
      let preview = ''
      if (cached) {
        if (mime.startsWith('image/')) {
          const src = `data:${esc(mime)};base64,${cached.data}`
          preview = flowBitmap(mime)
            ? `<button type="button" class="fx-resimgbtn" data-a="fc-res-view" data-v="${esc(r.id)}" title="打开图片预览" aria-label="打开图片预览：${esc(r.name)}"><img class="fx-resimg" src="${src}" alt="${esc(r.name)}"><span class="fx-resimg-badge">${icon('maximize-2')}查看</span></button>`
            : `<img class="fx-resimg" src="${src}" alt="${esc(r.name)}">`
        }
        else if (mime.startsWith('audio/')) preview = `<audio controls src="data:${esc(mime)};base64,${cached.data}"></audio>`
        else if (mime.startsWith('video/')) preview = `<video controls class="fx-resvideo" src="data:${esc(mime)};base64,${cached.data}"></video>`
        else if (attIsText(r)) {
          let text = ''
          try { text = new TextDecoder().decode(b64Bytes(cached.data)) } catch { text = '（文本解码失败，请下载查看）' }
          preview = `<pre class="fx-pre">${esc(cut(text, 20000))}</pre>`
        } else preview = '<p class="hint">该类型不支持内嵌预览，请下载查看。</p>'
      }
      // 所有类型共享同一套操作：查看 / 下载 / 添加到对话（与会话产物一致的资源操作机制）。
      return `<div class="fx-resrow">
        <div class="row">${icon(kindIcon)}<b class="grow fx-ellipsis">${esc(r.name)}</b><small>${esc(r.kind || '')} · ${((Number(r.size) || 0) / 1024).toFixed(1)} KB${r.sourceNode ? ' · ' + esc(r.sourceNode) : ''}</small></div>
        <div class="row fx-resactions">
        <button type="button" class="outline" data-a="fc-res-view" data-v="${esc(r.id)}">${icon('eye')}查看</button>
        <button type="button" class="outline" data-a="fc-res-download" data-v="${esc(r.id)}">${icon('download')}下载</button>
        <button type="button" class="outline" data-a="fc-res-chat" data-v="${esc(r.id)}">${icon('message-square-plus')}添加到对话</button></div>
        ${preview}${cached?.truncated ? '<p class="hint">资源过大，预览已截断。</p>' : ''}
      </div>`
    }).join('')}</div>`
  }
  const envLabel = (id) => {
    if (!id || id === 'local') return '本机'
    const envs = (typeof data !== 'undefined' && data?.environments) || []
    return envs.find((e) => e.id === id)?.name || id
  }

  // —— 校验 / 保存 / 运行 ——
  async function validate() {
    try {
      const r = await api('flow_validate', { workflow: clone(wf) })
      errs = r.errors || []
      renderStatusBadges()
      if (errs.length) {
        bottomOpen = true; activeTab = 'err'
        renderBottom()
        notify('验证发现 ' + errs.length + ' 个问题，已定位到节点')
        log('验证：' + errs.length + ' 个问题', 'err')
      } else {
        renderBottom()
        notify('验证通过')
        log('验证通过')
      }
    } catch (e) { notify('验证失败：' + e.message) }
  }
  // 未提交的「完整参数 JSON」：保存前尝试应用；无效则保留输入并阻止保存（不丢用户输入）。
  function applyPendingFullJson() {
    const ta = q('[data-fulljson]')
    const n = sel && nodeById(sel)
    if (!ta || !ta.isConnected || !n) return ''
    const raw = String(ta.value || '').trim()
    let val
    try { val = raw ? JSON.parse(raw) : {} } catch { return '完整参数 JSON 无效，已保留输入，未保存' }
    if (!val || typeof val !== 'object' || Array.isArray(val)) return '参数必须是 JSON 对象，已保留输入，未保存'
    if (JSON.stringify(val) !== JSON.stringify(n.params || {})) {
      pushUndo()
      n.params = val
      updateNode(n.id)
      markDirty()
    }
    return ''
  }
  // 检查属性面板里遗留的无效 JSON 文本（子节点参数 / 对象类字段），保存前拦截，避免重绘时丢失输入。
  function invalidJsonField() {
    const box = q('.fx-propsinner')
    if (!box || !sel) return ''
    for (const el of box.querySelectorAll('[data-cf="params"]')) {
      try {
        const v = JSON.parse(el.value || '{}')
        if (!v || typeof v !== 'object' || Array.isArray(v)) return '子节点参数必须是 JSON 对象，已保留输入，未保存'
      } catch { return '子节点参数必须是有效 JSON，已保留输入，未保存' }
    }
    for (const el of box.querySelectorAll('[data-fkey]')) {
      const key = el.dataset.fkey
      if (!OBJ_KEYS.has(key)) continue
      const raw = String(el.value || '').trim()
      if (!raw) continue
      const v = parseLenient(raw)
      if (typeof v === 'string' && !isExpr(v)) return key + ' 需要 JSON 对象或 {{表达式}}，已保留输入，未保存'
    }
    return ''
  }
  // Ctrl+S 前先提交焦点字段：blur 同步触发 change，复用现有字段写回/校验路径。
  function commitActiveEdit() {
    const el = document.activeElement
    if (!el || !dlg || !dlg.contains(el) || !isTyping(el)) return true
    if (el.classList.contains('fx-libsearch') || el.hasAttribute('data-runparams') || el.hasAttribute('data-newcase')) return true
    if (el.hasAttribute('data-fulljson')) {
      const err = applyPendingFullJson()
      if (err) { notify(err); return false }
      el.blur()
      return true
    }
    if (el.dataset.cf === 'params') {
      const raw = String(el.value || '').trim()
      try {
        const v = raw ? JSON.parse(raw) : {}
        if (!v || typeof v !== 'object' || Array.isArray(v)) { notify('子节点参数必须是 JSON 对象，已保留输入，未保存'); return false }
      } catch { notify('子节点参数必须是有效 JSON，已保留输入，未保存'); return false }
    }
    el.blur()
    return true
  }
  async function save() {
    const pendingErr = applyPendingFullJson()
    if (pendingErr) { notify(pendingErr); return }
    const badField = invalidJsonField()
    if (badField) { notify(badField); return }
    try {
      const saved = await api('flow_save', { workflow: clone(wf) })
      wf = clone(saved)
      if (!flowIds.includes(wf.id)) flowIds.push(wf.id)
      savedJson = JSON.stringify(wf)
      savedAt = Date.now()
      renderSaved()
      renderAll()
      if (!q('.fx-verpop').hidden) openVersions()
      notify('已保存 ' + (wf.name || wf.id))
      log('已保存 v' + (wf.version || 1))
    } catch (e) {
      notify('保存失败：' + e.message)
      log('保存失败：' + e.message, 'err')
      await validate()
    }
  }
  function openRunPanel(debugId) {
    if (running) return notify('正在运行中，请等待完成')
    if (debugId && !nodeById(debugId)) return notify('请先选中要调试的节点')
    debugTarget = debugId || null
    const pop = q('.fx-runpop')
    q('.fx-runtitle').innerHTML = debugId ? icon('bug') + '调试节点 ' + esc(debugId) : icon('play') + '运行工作流'
    q('[data-runparams]').value = lastRunParams
    const envs = (typeof data !== 'undefined' && data?.environments) || []
    q('[data-runenv]').innerHTML = `<option value="local">本机</option>` + envs.filter((e) => e.id !== 'local' && e.type !== 'local').map((e) => `<option value="${esc(e.id)}">${esc(e.name)}${e.connection && e.connection !== 'connected' ? '（' + esc(e.connection) + '）' : ''}</option>`).join('')
    pop.hidden = false
    closeMenu()
    q('.fx-verpop').hidden = true
    q('.fx-recoverpop').hidden = true
    icons(pop)
    q('[data-runparams]').focus()
  }
  async function startRun() {
    const raw = q('[data-runparams]').value.trim()
    let params = {}
    if (raw) {
      try { params = JSON.parse(raw) } catch { return notify('运行参数必须是有效 JSON') }
      if (!params || typeof params !== 'object' || Array.isArray(params)) return notify('运行参数必须是 JSON 对象')
    }
    const env = q('[data-runenv]').value || 'local'
    q('.fx-runpop').hidden = true
    lastRunParams = raw || '{}'
    running = true
    runError = ''; runErrNode = ''; runOutcome = ''; runRejectedNode = ''; clearApprovals()
    const debugId = debugTarget
    closeImageView({ restoreFocus: false })
    closeHistoryView({ restoreFocus: false })
    // 首次启动即生成并登记真实 runId：请求在途也可按它精确停止（flow_cancel {runId}）。
    // 同时固定 owner 会话与环境：之后切会话/换环境不影响本次运行的停止归属。
    activeRunId = newRunId(); stopState = ''; stopPoll++
    const runToken = ++runSeq
    runInfo = null
    bottomOpen = true; activeTab = 'rec'
    renderTop(); renderBottom(); renderStatusBadges()
    log((debugId ? '调试节点 ' + debugId : '开始运行') + ' · 环境 ' + envLabel(env))
    const t0 = performance.now()
    const { ui, ...runWf } = clone(wf)
    const context = typeof window.wyrmFlowContext === 'function' ? window.wyrmFlowContext() : null
    activeRunOwner = context?.sessionId || ''; activeRunEnv = env
    try {
      const r = await api(debugId ? 'flow_debug' : 'flow_run', {
        runId: activeRunId,
        workflow: runWf,
        params,
        environmentId: env,
        ...(context?.sessionId ? { id: context.sessionId } : {}),
        ...(context?.cwd ? { cwd: context.cwd } : {}),
        ...(context?.model ? { model: context.model } : {}),
        ...(debugId ? { nodeId: debugId } : {}),
      }, activeRunOwner || undefined)
      // 过期请求（已被新运行取代）不得回写当前运行状态。
      if (runToken !== runSeq) return
      runInfo = { ...r, ms: Math.round(performance.now() - t0), params, debugId, env, at: Date.now() }
      runOutcome = 'completed'
      const count = Object.keys(r.scope?.nodes || {}).length
      if (stopState === 'pending') {
        // 停止请求与完成竞态：以真实结果为准，不宣告已停止。
        log('运行在停止生效前已完成，未能停止')
        if (dlg.open) { notify('运行已完成，未能停止'); activeTab = 'rec' }
        else if (typeof toast === 'function') toast('工作流运行已完成，未能停止')
      } else {
        log('运行完成 · ' + count + ' 个节点 · ' + runInfo.ms + ' ms')
        if (dlg.open) { notify(debugId ? '调试完成' : '运行完成'); activeTab = 'rec' }
        else if (typeof toast === 'function') toast('工作流运行完成：' + (wf.name || wf.id))
      }
    } catch (e) {
      if (runToken !== runSeq) return
      const outcome = classifyRunError(e, humanReq?.nodeId || '')
      if (e.code === 'MEDIA_NOT_CONFIGURED') e.message += '。请打开设置 → 媒体预设，配置 baseUrl、model 与凭据引用；正式模式不会自动模拟。'
      runError = e.message
      runErrNode = outcome === 'failed' ? (allIds().find((nid) => e.message.includes(nid)) || '') : ''
      if (outcome === 'rejected') {
        log('运行已拒绝：' + e.message + (runRejectedNode ? '（节点 ' + runRejectedNode + '）' : ''), 'err')
        if (dlg.open) { activeTab = 'rec'; notify('运行已拒绝：后续节点未执行', 5000); if (runRejectedNode) centerOnNode(runRejectedNode) }
        else if (typeof toast === 'function') toast('工作流运行已被拒绝', 10000)
      } else if (outcome === 'cancelled') {
        log(stopState === 'pending' ? '运行已取消（停止已确认）' : '运行已取消', 'err')
        if (dlg.open) { activeTab = 'rec'; notify('运行已取消') }
        else if (typeof toast === 'function') toast('工作流运行已取消')
      } else {
        log('运行失败：' + e.message, 'err')
        if (dlg.open) { activeTab = 'err'; notify('运行失败：' + cut(e.message, 80)); if (runErrNode) centerOnNode(runErrNode) }
        else if (typeof toast === 'function') toast('工作流运行失败：' + cut(e.message, 80), 12000)
      }
    } finally {
      if (runToken !== runSeq) return
      running = false
      stopState = ''; activeRunId = ''; activeRunOwner = ''; activeRunEnv = ''; stopPoll++
      clearApprovals()
      if (!dlg.open && es) { es.close(); es = null }
      if (dlg.open) { renderTop(); renderBottom(); renderStatusBadges() }
    }
  }
  async function syncResumedApprovals(runId) {
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      if (!running || activeRunId !== runId) return
      const run = await api('flow_run_get', { runId }).catch(() => null)
      if (!run) continue
      const items = run.waitingAll?.length ? run.waitingAll : run.waiting ? [run.waiting] : []
      if (items.length) {
        setApprovalItems(items, runId)
        if (dlg.open) { bottomOpen = true; renderBottom(); renderStatusBadges() }
        return
      }
      if (run.status !== 'waiting' && run.status !== 'ready') return
    }
  }
  // 停止运行：UI 专用 flow_cancel { runId }（按运行 ID 精确取消，不触碰其它运行或会话任务）。
  // 受理后不立即宣告已停止：保持「正在停止…」，直到原 flow_run/flow_resume 请求以 ECANCELLED 收尾或按真实记录对账。
  async function stopRun() {
    if (!running || stopState === 'pending') return
    const runId = activeRunId, owner = activeRunOwner, env = activeRunEnv
    if (!runId) { notify('未取得本次运行的 runId，无法精确停止'); return }
    // 过期/其它运行的响应不得回写当前运行：每次 await 后核对 activeRunId。
    const stale = () => !running || activeRunId !== runId
    const cancelParams = { runId, ...(owner ? { id: owner } : {}), ...(env ? { environmentId: env } : {}) }
    stopState = 'pending'
    log('请求停止运行 ' + runId + '（等待运行引擎确认）')
    if (dlg.open) { renderTop(); renderBottom() }
    try {
      // 极早期停止（flow_run 请求尚在途中、服务端还未登记 runId）短暂重试，仍按真实结果反馈。
      let r = null
      for (let attempt = 0; attempt < 4; attempt++) {
        try { r = await api('flow_cancel', cancelParams, owner || undefined); break } catch (e) {
          if (stale()) return
          if (attempt < 3 && /运行不存在/.test(String(e?.message || ''))) {
            await new Promise((resolve) => setTimeout(resolve, 350))
            if (stale()) return
            continue
          }
          throw e
        }
      }
      if (stale()) return
      if (r && r.cancelled === true) {
        log('停止请求已受理，等待运行引擎结束确认')
        void reconcileStop(runId)
        return
      }
      // 未命中活跃运行：按真实记录对账，不谎报已停止。
      const rec = r?.status ? null : await api('flow_run_get', { runId }, owner || undefined).catch(() => null)
      if (stale()) return
      const status = String(r?.status || rec?.status || '')
      if (status === 'cancelled') { log('运行记录已为已取消，等待请求收尾'); void reconcileStop(runId); return }
      if (status === 'completed') { notify('运行已完成，未能停止'); return }
      if (status === 'rejected') { notify('运行已被拒绝结束，未能停止'); return }
      if (status === 'failed') { notify('运行已失败结束，未能停止'); return }
      notify('停止未生效：' + (r?.error || r?.message || '未找到该活跃运行'))
      stopState = ''
      if (dlg.open) { renderTop(); renderBottom() }
    } catch (e) {
      if (stale()) return
      notify('停止失败：' + (e?.message || '未知错误'))
      stopState = ''
      if (dlg.open) { renderTop(); renderBottom() }
    }
  }
  // 等待对账：只记录真实状态，不改变「正在停止…」为已停止；由原请求收尾决定最终显示。
  async function reconcileStop(runId) {
    const token = ++stopPoll
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1200))
      if (token !== stopPoll || !running || activeRunId !== runId) return
      const rec = await api('flow_run_get', { runId }, activeRunOwner || undefined).catch(() => null)
      if (!rec) continue
      if (rec.status === 'cancelled') { if (i === 0) log('运行记录已确认取消，等待请求收尾'); continue }
      if (rec.status === 'completed' || rec.status === 'rejected' || rec.status === 'failed') { log('运行已结束（' + rec.status + '），停止未生效'); return }
      if (i === 4) notify('停止请求已发出，运行引擎尚未结束，正在等待确认…')
    }
    if (token === stopPoll && running && activeRunId === runId && stopState === 'pending') notify('仍在等待运行引擎结束确认（尚未宣告已停止）')
  }

  async function resolveHuman(approved) {
    if (!humanReq || humanBusy) return
    const request = humanReq
    const { runId, nodeId, nodePath } = request
    humanBusy = true
    renderBottom()
    try {
      const r = await api('flow_human_resolve', { runId, nodeId, nodePath, approved })
      if (r.resolved) {
        approvalQueue.remove(request)
        humanReq = approvalQueue.current
        log('人工' + (approved ? '批准' : '拒绝') + ' · ' + (request.prompt || nodeId) + ' · ' + rejectConsequenceText(request))
      } else notify('该等待已失效（可能已处理或服务重启）')
    } catch (e) { notify('提交失败：' + e.message) }
    finally {
      humanBusy = false
      await syncApprovalQueue(runId)
      renderBottom()
      renderStatusBadges()
    }
  }
  async function openVersions() {
    const pop = q('.fx-verpop')
    const id = wf.id
    q('.fx-verlist').innerHTML = '<p class="hint">正在读取服务端版本…</p>'
    pop.hidden = false
    closeMenu()
    q('.fx-runpop').hidden = true
    q('.fx-recoverpop').hidden = true
    icons(pop)
    let list = []
    try { list = (await api('flow_versions', { id })) || [] } catch (e) { notify('读取版本失败：' + e.message) }
    if (!dlg.open || !wf || wf.id !== id) return
    q('.fx-verlist').innerHTML =
      `<p class="hint">版本恢复：恢复历史版本会生成一个新的当前版本（不恢复运行记录）。当前 v${esc(wf.version || 1)} · ${wf.nodes.length} 节点。</p>` +
      (list.length
        ? list.map((item) => `<div class="fx-verrow"><span class="grow">${hhmm(item.savedAt)} · v${esc(item.version)} · ${esc(item.name || wf.name)} · ${item.nodeCount} 节点</span><button type="button" class="outline" data-a="fc-ver-restore" data-v="${item.version}" title="版本恢复：恢复到 v${esc(item.version)}">${icon('history')}版本恢复</button></div>`).join('')
        : '<p class="hint">还没有历史版本；首次内容变更保存后会自动归档。</p>')
    icons(pop)
  }
  async function restoreVersion(version) {
    if (!Number.isInteger(version) || version < 1) return
    if (!window.confirm('版本恢复：恢复 v' + version + ' 会生成一个新的当前版本；未保存修改可通过撤销找回。继续？')) return
    try {
      const restored = await api('flow_restore', { id: wf.id, version })
      pushUndo()
      applySnapshot(JSON.stringify(restored))
      savedJson = JSON.stringify(wf)
      savedAt = Date.now()
      q('.fx-verpop').hidden = true
      renderSaved()
      notify('版本恢复完成：v' + version + ' → 当前 v' + wf.version)
      log('版本恢复 v' + version + ' → v' + wf.version)
    } catch (e) { notify('版本恢复失败：' + e.message) }
  }
  function exportFlow() {
    const blob = new Blob([JSON.stringify(wf, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = (wf.id || 'workflow') + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
    notify('已导出工作流 JSON')
  }
  async function importFlow(file) {
    try {
      if (file.size > 2 * 1024 * 1024) throw Error('工作流 JSON 不能超过 2MB')
      const data = JSON.parse(await file.text())
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) throw Error('工作流需要 nodes/edges 数组')
      let id = String(data.id || ('import-' + Date.now().toString(36))).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[.-]+/, '') || ('import-' + Date.now().toString(36))
      if (flowIds.includes(id)) id += '-' + Date.now().toString(36)
      pushUndo()
      wf = { ...data, id, name: String(data.name || '导入工作流'), version: 1 }
      delete wf.updatedAt
      delete wf.restoredFrom
      wf.ui ??= { pos: {} }
      ensurePositions()
      savedJson = ''
      savedAt = 0
      sel = null
      errs = []
      renderAll()
      q('.fx-verpop').hidden = true
      notify('已导入，请验证并保存')
      log('导入工作流 ' + id)
    } catch (e) { notify('导入失败：' + e.message) }
  }
  async function openRecovery() {
    const pop = q('.fx-recoverpop'), listBox = q('[data-recoverlist]')
    listBox.innerHTML = '<p class="hint">正在读取运行记录…</p>'
    pop.hidden = false
    closeMenu()
    q('.fx-verpop').hidden = true
    q('.fx-runpop').hidden = true
    icons(pop)
    let runs = []
    try { runs = (await api('flow_run_list')) || [] } catch (e) { notify('读取运行记录失败：' + e.message) }
    const context = typeof window.wyrmFlowContext === 'function' ? window.wyrmFlowContext() : null
    const mySession = context?.sessionId || null
    const labels = { waiting: '等待人工', ready: '待恢复', interrupted: '已中断', failed: '失败', rejected: '已拒绝', cancelled: '已取消', completed: '已完成', running: '运行中' }
    const resumable = new Set(['waiting', 'ready', 'interrupted', 'failed'])
    // 字段独立：workflowId（旧记录回落 workflow.id）、sessionId（旧记录回落 owner）、runId。
    const items = runs.filter((r) => (r.workflowId || r.workflow?.id) === wf.id && labels[r.status])
    listBox.innerHTML =
      `<p class="hint">运行恢复按该次运行的快照继续（不使用当前未保存修改）；已拒绝的运行不可恢复，已取消的运行不视为完成。版本回滚请用「版本历史」。</p>` +
      (items.length
        ? items.map((r) => {
          const runSession = r.sessionId ?? r.owner ?? null
          const sameSession = !mySession || !runSession || runSession === mySession
          const canResume = resumable.has(r.status) && sameSession
          const nodeLabel = r.waiting?.nodeId || r.rejectedNode?.nodeId || r.runId
          const note = !sameSession && resumable.has(r.status) ? '属于其他会话' : r.status === 'rejected' ? '已拒绝，不可恢复' : ''
          return `<div class="fx-verrow" data-run-id="${esc(r.runId)}" data-run-status="${esc(r.status)}"><span class="grow">${hhmm(r.updatedAt || r.createdAt)} · ${esc(labels[r.status])} · ${esc(nodeLabel)}${note ? ' · ' + esc(note) : ''}</span><button type="button" class="outline" data-a="fc-run-view" data-v="${esc(r.runId)}" title="只读查看该次运行的快照与产物（不修改当前画布）">${icon('eye')}查看</button>${canResume ? `<button type="button" class="outline" data-a="fc-recover-run" data-v="${esc(r.runId)}" title="运行恢复：按该次运行快照继续">${icon('play')}继续运行</button>` : ''}</div>`
        }).join('')
        : '<p class="hint">当前工作流没有可恢复的运行。</p>')
    icons(pop)
  }
  const runRecordToInfo = (rec, runId, prior) => ({
    ...rec, runId,
    outputs: rec.result ?? rec.outputs ?? {},
    scope: { nodes: rec.state && typeof rec.state === 'object' ? rec.state : {} },
    ms: 0, params: prior?.params || rec.params || {}, env: rec.environmentId || prior?.environmentId || 'local', at: Date.now(), resumed: true,
  })
  async function resumeRun(runId) {
    if (running) return notify('正在运行中，请等待完成')
    let prior = null
    let owner = ''
    let runToken = 0
    try {
      prior = await api('flow_run_get', { runId })
      if (!prior) throw Error('运行记录不存在')
      if (prior.status === 'rejected') { notify('该运行已被拒绝，不能恢复'); return }
      if (prior.status === 'cancelled') { notify('该运行已取消，请重新运行'); return }
      if (prior.status === 'completed') {
        // 恢复前已结束（如等待期间已被批准）：按真实记录展示已完成，不重复提交、不重放。
        runInfo = runRecordToInfo(prior, runId, prior)
        runOutcome = 'completed'
        runError = ''
        log('运行已完成（恢复前已结束），无需恢复')
        notify('运行已完成，无需恢复')
        if (dlg.open) { renderTop(); renderBottom(); renderStatusBadges() }
        return
      }
      const context = typeof window.wyrmFlowContext === 'function' ? window.wyrmFlowContext() : null
      // 恢复开始时固定归属：优先运行记录自身归属（旧记录回落 owner），无归属运行才用当前上下文。
      owner = prior.sessionId ?? prior.owner ?? context?.sessionId ?? ''
      q('.fx-recoverpop').hidden = true
      running = true
      closeImageView({ restoreFocus: false })
      closeHistoryView({ restoreFocus: false })
      activeRunId = runId; activeRunOwner = owner; activeRunEnv = prior.environmentId || 'local'; stopState = ''; stopPoll++
      runToken = ++runSeq
      runError = ''; runErrNode = ''; runOutcome = ''; runRejectedNode = ''; clearApprovals(); runInfo = null; debugTarget = null
      // 活动等待被 flow_resume 并入时不会重发 flow_human_waiting：立即从权威 waiting/waitingAll 回填审批项，不依赖新事件。
      const priorItems = prior.waitingAll?.length ? prior.waitingAll : prior.waiting ? [prior.waiting] : []
      if (priorItems.length) setApprovalItems(priorItems, runId)
      lastRunParams = JSON.stringify(prior.params || {})
      bottomOpen = true; activeTab = 'rec'
      renderTop(); renderBottom(); renderStatusBadges()
      log('运行恢复 ' + runId + ' · 快照工作流 ' + (prior.workflowId || prior.workflow?.id || '') + ' · ' + envLabel(prior.environmentId || 'local'))
      // 等待中的运行（含外部已决议但未收尾）继续以权威记录对账，审批项/终态以服务端为准。
      void syncResumedApprovals(runId)
      const t0 = performance.now()
      // 恢复字段独立：runId 决定运行记录与冻结快照；sessionId/workflowId 仅用于归属校验；不发送当前画布的 workflow。
      const workflowId = prior.workflowId ?? prior.workflow?.id ?? wf.id
      const r = await api('flow_resume', {
        ...(owner ? { id: owner } : {}),
        runId,
        params: prior.params || {},
        environmentId: prior.environmentId || 'local',
        cwd: prior.cwd,
        ...(owner ? { sessionId: owner } : {}),
        ...(workflowId ? { workflowId } : {}),
      }, owner || undefined)
      if (runToken !== runSeq) return
      runInfo = { ...r, runId, ms: Math.round(performance.now() - t0), params: prior.params || {}, env: prior.environmentId || 'local', at: Date.now(), resumed: true }
      runOutcome = 'completed'
      if (stopState === 'pending') { log('运行恢复在停止生效前已完成，未能停止'); notify('运行恢复已完成，未能停止') }
      else { log('运行恢复完成 · ' + runInfo.ms + ' ms（按运行快照）'); notify('运行恢复完成（按运行快照）') }
    } catch (e) {
      if (runToken && runToken !== runSeq) return
      // 抢先完成（等待期间已被批准/已取消/已拒绝）：flow_resume 返回不可恢复类错误时按 runId 重读真实终态，
      // 不误报运行失败、不重复提交、不重放已完成节点。
      const notResumable = e?.code === 'ENOTRESUMABLE' || /无需恢复|无需续跑|已取消|不可恢复|无法恢复|正在执行或状态未知|已被拒绝/.test(String(e?.message || ''))
      if (notResumable) {
        const rec = await api('flow_run_get', { runId }, owner || undefined).catch(() => null)
        if (rec?.status === 'completed') {
          runInfo = runRecordToInfo(rec, runId, prior)
          runOutcome = 'completed'; runError = ''; runRejectedNode = ''
          log('运行已完成（恢复前已结束），无需恢复')
          notify('运行已完成，无需恢复')
          return
        }
        if (rec?.status === 'rejected') {
          runOutcome = 'rejected'; runRejectedNode = rec.rejectedNode?.nodeId || ''; runError = rec.error || '该运行已被拒绝，不能恢复'
          log('运行恢复被拒绝：' + runError, 'err'); notify('该运行已被拒绝，不能恢复')
          return
        }
        if (rec?.status === 'cancelled') {
          runOutcome = 'cancelled'; runError = '该运行已取消'
          log('运行已取消（恢复前已取消）', 'err'); notify('该运行已取消，请重新运行')
          return
        }
        if (rec?.status === 'failed') {
          runOutcome = 'failed'; runError = rec.error || e.message
          log('运行恢复失败：' + runError, 'err'); notify('运行恢复失败：' + runError)
          return
        }
      }
      const outcome = classifyRunError(e, humanReq?.nodeId || '')
      if (e.code === 'MEDIA_NOT_CONFIGURED') e.message += '。请打开设置 → 媒体预设完成配置；正式模式不会自动模拟。'
      runError = e.message
      if (outcome === 'rejected') { log('运行恢复被拒绝：' + e.message, 'err'); notify('该运行已被拒绝，不能恢复') }
      else if (outcome === 'cancelled') { log(stopState === 'pending' ? '运行恢复已取消（停止已确认）' : '运行恢复已取消', 'err'); notify('运行已取消') }
      else { log('运行恢复失败：' + e.message, 'err'); notify('运行恢复失败：' + e.message) }
    } finally {
      if (runToken && runToken !== runSeq) return
      if (runToken) {
        running = false
        stopState = ''; activeRunId = ''; activeRunOwner = ''; activeRunEnv = ''; stopPoll++
        clearApprovals()
      }
      if (dlg.open) { renderTop(); renderBottom(); renderStatusBadges() }
    }
  }

  // —— 连线交互 ——
  function clearPending() {
    pending = null
    const stage = q('.fx-stage')
    stage.classList.remove('fx-connecting')
    q('.fx-connecthint').hidden = true
    const pv = q('.fx-preview')
    if (pv) pv.setAttribute('d', '')
    qa('.fx-port.fx-armed').forEach((p) => p.classList.remove('fx-armed'))
    qa('.fx-armed-node').forEach((p) => p.classList.remove('fx-armed-node'))
  }
  function startPending(port, id) {
    if (pending && ((pending.from && port === 'in' && pending.from !== id) || (pending.to && port === 'out' && pending.to !== id))) {
      const from = pending.from || id, to = pending.to || id
      clearPending()
      addEdge(from, to)
      return
    }
    if (pending && (pending.from === id || pending.to === id)) { clearPending(); return }
    clearPending()
    pending = port === 'out' ? { from: id } : { to: id }
    q('.fx-stage').classList.add('fx-connecting')
    const hint = q('.fx-connecthint')
    hint.hidden = false
    hint.innerHTML = icon('cable') + (port === 'out' ? '点击目标节点的输入端口完成连线' : '点击来源节点的输出端口完成连线') + '（Esc 取消）'
    icons(hint)
    const el = q(`.fx-node[data-node="${CSS.escape(id)}"]`)
    el?.classList.add('fx-armed-node')
    el?.querySelector(`.fx-port[data-port="${port}"]`)?.classList.add('fx-armed')
  }
  function portPos(id, port) {
    const p = posOf(id)
    return { x: p.x + (port === 'out' ? NW : 0), y: p.y + NH / 2 }
  }
  function updatePreview(clientX, clientY) {
    if (!pending) return
    const stage = q('.fx-stage'), rect = stage.getBoundingClientRect(), Z = stageZoom(stage) || 1
    const wx = ((clientX - rect.left) / Z - view.x) / view.z, wy = ((clientY - rect.top) / Z - view.y) / view.z
    const a = pending.from ? portPos(pending.from, 'out') : { x: wx, y: wy }
    const b = pending.from ? { x: wx, y: wy } : portPos(pending.to, 'in')
    q('.fx-preview').setAttribute('d', `M ${a.x} ${a.y} C ${a.x + 50} ${a.y}, ${b.x - 50} ${b.y}, ${b.x} ${b.y}`)
  }

  // —— 顶部「更多」菜单（导入/导出/版本历史/运行恢复） ——
  function closeMenu() {
    const menu = q('.fx-menu'), btnEl = q('.fx-morebtn')
    if (!menu || menu.hidden) { if (btnEl) btnEl.setAttribute('aria-expanded', 'false'); return }
    const hadFocus = menu.contains(document.activeElement)
    menu.hidden = true
    if (btnEl) btnEl.setAttribute('aria-expanded', 'false')
    if (hadFocus) btnEl?.focus()
  }
  function toggleMenu(force) {
    const menu = q('.fx-menu'), btnEl = q('.fx-morebtn')
    if (!menu || !btnEl) return
    const open = force !== undefined ? force : menu.hidden
    if (!open) return closeMenu()
    // 菜单跟随「更多」按钮定位，窄窗口不超出视口。
    const dr = dlg.getBoundingClientRect(), br = btnEl.getBoundingClientRect(), Z = layoutZoom(dlg) || 1
    // 菜单在 dialog 内按布局 px 定位：视觉差值除以倍率。
    menu.style.top = Math.round((br.bottom - dr.top) / Z + 6) + 'px'
    menu.style.right = Math.max(8, Math.round((dr.right - br.right) / Z)) + 'px'
    menu.hidden = false
    btnEl.setAttribute('aria-expanded', 'true')
    icons(menu)
    menu.querySelector('button')?.focus()
  }

  // —— 对话框构建（一次性） ——
  function buildDialog() {
    if (dlg) return
    dlg = document.createElement('dialog')
    dlg.className = 'flowx'
    dlg.id = 'flowx'
    dlg.innerHTML = `
      <div class="fx-shell">
        <header class="fx-top">
          <button type="button" class="fx-back" data-a="fc-back" title="返回工作流列表" aria-label="返回工作流列表">${icon('arrow-left')}<span class="fx-btn-label">工作流</span></button>
          <div class="fx-title">
            <input type="text" class="fx-name" maxlength="100" placeholder="工作流名称" aria-label="工作流名称">
            <span class="fx-saved"></span>
          </div>
          <div class="fx-topgroups">
            <div class="fx-tgroup" role="group" aria-label="验证、调试与运行">
              ${btn('fc-validate', icon('shield-check') + '<span class="fx-btn-label">验证</span>', 'outline', '', '验证连线与结构')}
              ${btn('fc-debug', icon('bug') + '<span class="fx-btn-label">调试</span>', 'outline', '', '选中节点后单节点试运行')}
              ${btn('fc-run', icon('play') + '<span class="fx-btn-label">运行</span>', 'primary', '', '运行整个工作流')}
              <button type="button" class="btn outline fx-stopbtn" data-a="fc-stop" title="停止本次运行（按 runId 精确取消）" aria-label="停止运行" hidden></button>
              ${btn('fc-save', icon('save') + '<span class="fx-btn-label">保存</span>', 'outline', '', '保存工作流 (Ctrl+S)')}
              ${btn('fc-recover', icon('rotate-ccw') + '<span class="fx-btn-label">恢复</span>', 'outline', '', '运行恢复：继续等待人工或已中断的运行')}
            </div>
            <div class="fx-tgroup" role="group" aria-label="更多操作">
              <button type="button" class="btn outline fx-morebtn" data-a="fc-more" title="更多操作：导入、导出、版本历史、运行恢复" aria-label="更多操作" aria-haspopup="menu" aria-expanded="false">${icon('ellipsis')}<span class="fx-btn-label">更多</span></button>
            </div>
          </div>
        </header>
        <input type="file" accept="application/json,.json" data-flowfile hidden>
        <div class="fx-main">
          <aside class="fx-lib">
            <div class="fx-libhead"><div class="row"><input type="search" class="fx-libsearch grow" placeholder="搜索节点…" aria-label="搜索节点"><button type="button" class="icon fx-lib-toggle" data-a="fc-lib-toggle" title="收起节点库" aria-label="收起节点库" aria-expanded="true"></button></div></div>
            <div class="fx-liblist"></div>
          </aside>
          <div class="fx-stage">
            <div class="fx-world">
              <svg class="fx-svg" width="1" height="1" aria-hidden="true">
                <defs>
                  <marker id="fx-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="fx-marker" d="M0 0L10 5L0 10z"/></marker>
                  <marker id="fx-arrow-ok" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="fx-marker-ok" d="M0 0L10 5L0 10z"/></marker>
                  <marker id="fx-arrow-run" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="fx-marker-run" d="M0 0L10 5L0 10z"/></marker>
                  <marker id="fx-arrow-bad" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="fx-marker-bad" d="M0 0L10 5L0 10z"/></marker>
                </defs>
                <g class="fx-eg"></g>
                <path class="fx-preview" d=""/>
              </svg>
            </div>
            <div class="fx-empty" hidden><p>${icon('mouse-pointer-2')}</p><p>从左侧节点库点击或拖入节点开始编排</p></div>
            <button type="button" class="fx-reopen fx-reopen-lib" data-a="fc-lib-toggle" title="展开节点库" hidden></button>
            <button type="button" class="fx-reopen fx-reopen-props" data-a="fc-props-toggle" title="展开属性面板" hidden></button>
            <button type="button" class="fx-viewhint" data-a="fc-fit" title="显示全部节点" hidden></button>
            <div class="fx-connecthint" hidden></div>
            <div class="fx-tools">
              ${ib('fc-undo', 'undo-2', '撤销 (Ctrl+Z)')}
              ${ib('fc-redo', 'redo-2', '重做 (Ctrl+Shift+Z)')}
              ${ib('fc-layout', 'network', '自动布局')}
              ${ib('fc-fit', 'maximize', '全图：显示全部节点')}
              ${ib('fc-sel', 'locate-fixed', '回到选中节点')}
              ${ib('fc-runlocate', 'crosshair', '定位当前执行节点')}
              ${ib('fc-zoomout', 'zoom-out', '缩小')}
              <span class="fx-zoomlabel">100%</span>
              ${ib('fc-zoomin', 'zoom-in', '放大')}
            </div>
            <div class="fx-minimap" role="img" aria-label="画布小地图"><svg viewBox="0 0 140 90"></svg></div>
            <div class="fx-toast" role="status"></div>
          </div>
          <aside class="fx-props">
            <div class="fx-propsbar">
              <span class="fx-propsbar-title">${icon('sliders-horizontal')}属性</span>
              <span class="grow"></span>
              <button type="button" class="icon fx-props-widebtn" data-a="fc-props-wide" title="选中节点后可加宽属性面板" aria-label="加宽属性面板" aria-pressed="false"></button>
              <button type="button" class="icon fx-props-toggle" data-a="fc-props-toggle" title="收起属性面板" aria-label="收起属性面板" aria-expanded="true"></button>
            </div>
            <div class="fx-propsinner"></div>
          </aside>
        </div>
        <div class="fx-bottom fx-closed"></div>
      </div>
      <div class="fx-pop fx-menu" role="menu" aria-label="更多操作" hidden>
        <button type="button" role="menuitem" data-a="fc-import"><span>${icon('upload')}<b>导入工作流 JSON</b></span><small>从本地文件载入为新工作流</small></button>
        <button type="button" role="menuitem" data-a="fc-export"><span>${icon('download')}<b>导出工作流 JSON</b></span><small>下载当前画布内容</small></button>
        <div class="fx-menu-sep" role="separator"></div>
        <button type="button" role="menuitem" data-a="fc-versions"><span>${icon('history')}<b>版本历史</b></span><small>版本恢复：回滚到历史版本（生成新版本）</small></button>
      </div>
      <div class="fx-pop fx-runpop" hidden>
        <h4 class="fx-runtitle"></h4>
        <label>运行参数 JSON<small>input</small></label>
        <textarea rows="5" class="fx-code" data-runparams spellcheck="false">{}</textarea>
        <label>运行环境</label>
        <select data-runenv></select>
        <p class="hint">以当前会话身份运行；代码/工具节点在所选环境执行，未保存的修改也会参与本次运行。</p>
        <div class="row fx-popbtns">${btn('fc-runclose', '取消', 'outline')}${btn('fc-runstart', icon('play') + '开始运行', 'primary')}</div>
      </div>
      <div class="fx-pop fx-verpop" hidden>
        <h4>${icon('history')}版本历史</h4>
        <div class="fx-verlist"></div>
        <div class="row fx-popbtns">${btn('fc-verclose', '关闭', 'outline')}</div>
      </div>
      <div class="fx-pop fx-recoverpop" hidden>
        <h4>${icon('rotate-ccw')}运行恢复</h4>
        <div class="fx-verlist" data-recoverlist></div>
        <div class="row fx-popbtns">${btn('fc-recover-close', '关闭', 'outline')}</div>
      </div>
      <div class="fx-pop fx-closepop" hidden>
        <h4>${icon('circle-alert')}有未保存更改</h4>
        <p class="hint">关闭前是否保存当前工作流？</p>
        <div class="row fx-popbtns">${btn('fc-close-cancel', '取消', 'outline')}${btn('fc-close-discard', '放弃更改', 'outline')}${btn('fc-close-save', icon('save') + '保存并关闭', 'primary')}</div>
      </div>
      `
    document.body.appendChild(dlg)
    wireEvents()
    applyPanels()
    icons()
  }

  // —— 事件接线 ——
  function wireEvents() {
    const minimap = q('.fx-minimap'), miniStage = q('.fx-stage')
    let miniDrag = null
    const minimapNavigate = (clientX, clientY) => {
      const svg = q('.fx-minimap svg')
      if (!minimapTransform || !svg || !miniStage || !miniStage.clientWidth || !miniStage.clientHeight) return
      const rect = svg.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const mx = (clientX - rect.left) / rect.width * MINI_W, my = (clientY - rect.top) / rect.height * MINI_H
      const t = minimapTransform
      const wx = (mx - t.ox) / t.scale + t.minX, wy = (my - t.oy) / t.scale + t.minY
      view.x = miniStage.clientWidth / 2 - wx * view.z
      view.y = miniStage.clientHeight / 2 - wy * view.z
      viewMode = 'custom'
      applyView()
    }
    minimap?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !minimapTransform) return
      e.preventDefault()
      e.stopPropagation()
      miniDrag = e.pointerId
      try { minimap.setPointerCapture(e.pointerId) } catch {}
      minimapNavigate(e.clientX, e.clientY)
    })
    minimap?.addEventListener('pointermove', (e) => { if (miniDrag === e.pointerId) minimapNavigate(e.clientX, e.clientY) })
    const endMiniDrag = (e) => {
      if (miniDrag !== e.pointerId) return
      miniDrag = null
      try { minimap.releasePointerCapture(e.pointerId) } catch {}
    }
    minimap?.addEventListener('pointerup', endMiniDrag)
    minimap?.addEventListener('pointercancel', endMiniDrag)
    new ResizeObserver(() => {
      const w = miniStage.clientWidth, h = miniStage.clientHeight
      const changed = lastStageSize.w > 0 && lastStageSize.h > 0 && (w !== lastStageSize.w || h !== lastStageSize.h)
      lastStageSize = { w, h }
      layoutStageChrome()
      renderMinimap()
      if (changed) ensureSelectedVisible()
    }).observe(miniStage)
    // 点击代理：fc-* 动作全部拦截，避免 app.js 的 document.onclick 误处理。
    dlg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]')
      if (b && dlg.contains(b)) {
        const a = b.dataset.a, v = b.dataset.v || ''
        if (a.startsWith('fc-')) {
          e.preventDefault()
          e.stopPropagation()
          if (a !== 'fc-more') closeMenu()
          handleAction(a, v, b)
          return
        }
      }
      closeMenu()
      const port = e.target.closest('.fx-port')
      if (port) {
        e.stopPropagation()
        if (!suppressClick) startPending(port.dataset.port, port.dataset.node)
        return
      }
      const hit = e.target.closest('.fx-ehit')
      if (hit) {
        e.stopPropagation()
        if (!suppressClick) removeEdge(Number(hit.dataset.edge))
        return
      }
      const card = e.target.closest('.fx-node')
      if (card) {
        if (suppressClick) return
        e.stopPropagation()
        selectNode(card.dataset.node)
        return
      }
      if (e.target.closest('.fx-stage') && !e.target.closest('.fx-tools') && !suppressClick) clearPending()
    })
    // 名称只在 change 提交（input 期间不改数据，保证撤销快照是编辑前状态）。
    dlg.addEventListener('input', (e) => {
      if (e.target.classList.contains('fx-libsearch')) renderLibrary()
    })
    dlg.addEventListener('change', (e) => {
      const t = e.target
      if (t.matches('[data-flowfile]')) {
        const file = t.files?.[0]
        if (file) importFlow(file)
        t.value = ''
        return
      }
      if (t.classList.contains('fx-name')) { pushUndo(); wf.name = t.value; markDirty(); return }
      const n = sel ? nodeById(sel) : null
      if (!n) return
      if (t.dataset.fkey !== undefined) { applyField(n, t.dataset.fkey, t.value, t); return }
      if (t.dataset.cf) {
        const row = t.closest('.fx-child')
        const sub = subOf(n, row.dataset.scope)
        const child = sub.nodes[Number(row.dataset.i)]
        if (!child) return
        if (t.dataset.cf === 'kind') {
          pushUndo()
          child.kind = t.value
          updateNode(n.id)
          markDirty()
        } else {
          let val
          try { val = JSON.parse(t.value || '{}') } catch { notify('子节点参数必须是有效 JSON（已保留输入，未写回）'); return }
          if (!val || typeof val !== 'object' || Array.isArray(val)) { notify('子节点参数必须是 JSON 对象（已保留输入，未写回）'); return }
          pushUndo()
          child.params = val
          updateNode(n.id)
          markDirty()
        }
      }
    })
    // 单行输入回车即提交（触发 change）
    dlg.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey
      // 画布内图片预览 / 历史只读查看打开时：只保留 Ctrl+S 保存；其余画布快捷键（Delete/Ctrl+Z 等）不作用于画布。
      if (imgView || histView) {
        if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); if (commitActiveEdit()) save() }
        return
      }
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.target.classList.contains('fx-name')) { e.target.blur(); return }
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); if (commitActiveEdit()) save(); return }
      // 输入框内保留原生文本撤销/重做，不劫持画布历史。
      if (mod && e.key.toLowerCase() === 'z') {
        if (isTyping(e.target)) return
        e.preventDefault(); e.stopPropagation(); e.shiftKey ? doRedo() : doUndo(); return
      }
      if (mod && e.key.toLowerCase() === 'y') {
        if (isTyping(e.target)) return
        e.preventDefault(); e.stopPropagation(); doRedo(); return
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel && !isTyping(e.target)) { e.preventDefault(); removeNode(sel) }
    })
    // Esc 优先在 keydown 捕获阶段处理：逐层关闭画布内浮层（图片预览 → 历史查看 → 连线/弹层），
    // 不依赖 dialog 的 cancel 事件（连续 Esc 时第二次 cancel 可能不可取消，会直接关闭整个画布）。
    dlg.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing) return
      const stop = () => { e.preventDefault(); e.stopPropagation() }
      if (imgView) { stop(); closeImageView(); return }
      if (histView) { stop(); closeHistoryView(); return }
      if (pending) { stop(); clearPending(); return }
      if (!q('.fx-menu').hidden) { stop(); closeMenu(); return }
      if (!q('.fx-runpop').hidden) { stop(); q('.fx-runpop').hidden = true; return }
      if (!q('.fx-verpop').hidden) { stop(); q('.fx-verpop').hidden = true; return }
      if (!q('.fx-recoverpop').hidden) { stop(); q('.fx-recoverpop').hidden = true; return }
      if (!q('.fx-closepop').hidden) { stop(); q('.fx-closepop').hidden = true; return }
      // 其余情况交给 dialog 原生 cancel → closeCanvas（未保存时弹确认）。
    }, true)
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault()
      if (imgView) return closeImageView()
      if (histView) return closeHistoryView()
      if (pending) return clearPending()
      if (!q('.fx-menu').hidden) { closeMenu(); return }
      if (!q('.fx-runpop').hidden) { q('.fx-runpop').hidden = true; return }
      if (!q('.fx-verpop').hidden) { q('.fx-verpop').hidden = true; return }
      if (!q('.fx-recoverpop').hidden) { q('.fx-recoverpop').hidden = true; return }
      if (!q('.fx-closepop').hidden) { q('.fx-closepop').hidden = true; return }
      closeCanvas()
    })
    // 画布拖拽 / 平移
    const stage = q('.fx-stage')
    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      if (e.target.closest('.fx-port') || e.target.closest('.fx-tools') || e.target.closest('.fx-minimap') || e.target.closest('button')) return
      const card = e.target.closest('.fx-node')
      if (card) {
        const id = card.dataset.node, p = posOf(id)
        drag = { type: 'node', id, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y, moved: false, before: JSON.stringify(wf), el: card }
        // 捕获在卡片上：click 仍落在卡片内，选中逻辑不被指针捕获重定向。
        try { card.setPointerCapture(e.pointerId) } catch {}
      } else if (!e.target.closest('.fx-ehit')) {
        drag = { type: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y, moved: false, el: stage }
        try { stage.setPointerCapture(e.pointerId) } catch {}
      } else return
    })
    stage.addEventListener('pointermove', (e) => {
      if (pending) updatePreview(e.clientX, e.clientY)
      if (!drag) return
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true
      if (!drag.moved) return
      const Z = stageZoom(stage) || 1
      if (drag.type === 'node') {
        // 视觉位移 → 布局位移（/Z）→ 世界位移（/view.z）
        setPos(drag.id, drag.ox + dx / Z / view.z, drag.oy + dy / Z / view.z)
        const el = q(`.fx-node[data-node="${CSS.escape(drag.id)}"]`)
        const p = posOf(drag.id)
        if (el) { el.style.left = p.x + 'px'; el.style.top = p.y + 'px' }
        scheduleEdges()
      } else {
        view.x = drag.ox + dx / Z
        view.y = drag.oy + dy / Z
        applyView()
      }
    })
    const endDrag = (e) => {
      if (!drag) return
      if (drag.type === 'node' && drag.moved) {
        pushUndo(drag.before)
        markDirty()
      }
      if (drag.type === 'pan' && !drag.moved) clearPending()
      suppressClick = drag.moved
      setTimeout(() => { suppressClick = false }, 0)
      try { drag.el.releasePointerCapture(e.pointerId) } catch {}
      drag = null
    }
    stage.addEventListener('pointerup', endDrag)
    stage.addEventListener('pointercancel', endDrag)
    stage.addEventListener('wheel', (e) => {
      e.preventDefault()
      zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY)
    }, { passive: false })
    // 节点库拖放
    dlg.addEventListener('dragstart', (e) => {
      const item = e.target.closest('.fx-libitem')
      if (!item) return
      e.dataTransfer.setData('text/x-fx-kind', item.dataset.v)
      e.dataTransfer.effectAllowed = 'copy'
    })
    stage.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('text/x-fx-kind')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' }
    })
    stage.addEventListener('drop', (e) => {
      const kind = e.dataTransfer.getData('text/x-fx-kind')
      if (!kind) return
      e.preventDefault()
      const rect = stage.getBoundingClientRect(), Z = stageZoom(stage) || 1
      addNode(kind, ((e.clientX - rect.left) / Z - view.x) / view.z - NW / 2, ((e.clientY - rect.top) / Z - view.y) / view.z - NH / 2)
    })
  }
  function selectNode(id) {
    if (sel === id) { renderProps(true); return }
    const prev = sel
    sel = id
    if (prev) updateNode(prev)
    updateNode(id)
    renderProps(true)
    renderTop()
    applyPanels()
    if (bottomOpen && activeTab === 'io') renderBottom()
  }

  // —— 动作分发 ——
  function handleAction(a, v, b) {
    switch (a) {
      case 'fc-back': closeCanvas(); break
      case 'fc-validate': validate(); break
      case 'fc-save': save(); break
      case 'fc-run': openRunPanel(null); break
      case 'fc-debug': openRunPanel(sel); break
      case 'fc-node-open': sel = v; renderProps(true); renderWorld(); renderTop(); applyPanels(); break
      case 'fc-node-run': sel = v; openRunPanel(v); renderWorld(); renderTop(); applyPanels(); break
      case 'fc-node-resume': openRecovery(); break
      case 'fc-lib-toggle': panels.lib = !panels.lib; applyPanels(); break
      case 'fc-props-toggle': panels.props = !panels.props; applyPanels(); break
      case 'fc-props-wide': panels.wide = !panels.wide; applyPanels(); break
      case 'fc-more': toggleMenu(); break
      case 'fc-versions': openVersions(); break
      case 'fc-lib-mode': {
        const [key, kind] = v.split(':')
        if (LIB_MODES[key]?.modes.some(([k]) => k === kind)) { libMode[key] = kind; renderLibrary() }
        break
      }
      case 'fc-add': {
        const stage = q('.fx-stage')
        const cx = (stage.clientWidth / 2 - view.x) / view.z - NW / 2
        const cy = (stage.clientHeight / 2 - view.y) / view.z - NH / 2
        const jitter = (wf.nodes.length % 5) * 26
        addNode(v, cx + jitter, cy + jitter)
        break
      }
      case 'fc-del': removeNode(v); break
      case 'fc-undo': doUndo(); break
      case 'fc-redo': doRedo(); break
      case 'fc-layout': autoLayout(); break
      case 'fc-fit':
        if (viewMode === 'all' && viewBeforeFit) { view = { ...viewBeforeFit }; viewBeforeFit = null; viewMode = 'custom'; applyView() }
        else { if (viewMode !== 'all') viewBeforeFit = { ...view }; fitAllView() }
        break
      case 'fc-sel': if (sel && nodeById(sel)) centerOnNode(sel); else notify('请先选中一个节点'); break
      case 'fc-runlocate': {
        const target = execTarget()
        if (!target) { notify('当前没有等待人工或失败的节点'); break }
        if (!isTyping(document.activeElement)) selectNode(target)
        centerOnNode(target)
        break
      }
      case 'fc-zoomin': zoomAt(1.2); break
      case 'fc-zoomout': zoomAt(1 / 1.2); break
      case 'fc-tab': activeTab = v; bottomOpen = true; renderBottom(); break
      case 'fc-prop-tab': propsTab = v; renderProps(false); break
      case 'fc-bottom-toggle': bottomOpen = !bottomOpen; renderBottom(); break
      case 'fc-locate':
        if (v && nodeById(v)) { selectNode(v); centerOn(v) }
        else if (v) notify('该问题不在具体节点上：' + v)
        break
      case 'fc-runclose': q('.fx-runpop').hidden = true; break
      case 'fc-runstart': startRun(); break
      case 'fc-human-ok': resolveHuman(true); break
      case 'fc-human-no': resolveHuman(false); break
      case 'fc-verclose': q('.fx-verpop').hidden = true; break
      case 'fc-ver-restore': restoreVersion(Number(v)); break
      case 'fc-recover': openRecovery(); break
      case 'fc-recover-close': q('.fx-recoverpop').hidden = true; break
      case 'fc-recover-run': resumeRun(v); break
      case 'fc-export': exportFlow(); break
      case 'fc-import': q('[data-flowfile]').click(); break
      case 'fc-applyjson': {
        const n = sel && nodeById(sel)
        if (!n) break
        const ta = q('[data-fulljson]')
        let val
        try { val = JSON.parse(ta.value || '{}') } catch { notify('参数必须是有效 JSON'); break }
        if (!val || typeof val !== 'object' || Array.isArray(val)) { notify('参数必须是 JSON 对象'); break }
        pushUndo()
        n.params = val
        updateNode(n.id)
        renderProps(true)
        markDirty()
        notify('参数已应用')
        break
      }
      case 'fc-child-add': {
        const n = sel && nodeById(sel)
        if (!n) break
        pushUndo()
        const sub = subOf(n, v)
        sub.nodes ??= []
        sub.nodes.push({ id: genId('n'), kind: 'set', params: {} })
        rechain(sub)
        updateNode(n.id)
        renderProps(true)
        markDirty()
        break
      }
      case 'fc-child-del': case 'fc-child-up': case 'fc-child-down': {
        const n = sel && nodeById(sel)
        if (!n) break
        const [scope, iRaw] = v.split('|')
        const i = Number(iRaw)
        const sub = subOf(n, scope)
        if (!sub.nodes?.[i]) break
        if (a !== 'fc-child-del') {
          const j = a === 'fc-child-up' ? i - 1 : i + 1
          if (j < 0 || j >= sub.nodes.length) break
          pushUndo()
          ;[sub.nodes[i], sub.nodes[j]] = [sub.nodes[j], sub.nodes[i]]
        } else {
          pushUndo()
          sub.nodes.splice(i, 1)
        }
        rechain(sub)
        updateNode(n.id)
        renderProps(true)
        markDirty()
        break
      }
      case 'fc-case-add': {
        const n = sel && nodeById(sel)
        if (!n) break
        const input = q('[data-newcase]')
        const key = (input?.value || '').trim()
        if (!key) { notify('请填写分支键'); break }
        if (/[|:]/.test(key)) { notify('分支键不能包含 | 或 :'); break }
        if (n.branches && Object.hasOwn(n.branches, key)) { notify('分支键已存在'); break }
        pushUndo()
        n.branches ??= {}
        n.branches[key] = { nodes: [], edges: [] }
        updateNode(n.id)
        renderProps(true)
        markDirty()
        break
      }
      case 'fc-case-del': {
        const n = sel && nodeById(sel)
        if (!n || !n.branches?.[v]) break
        pushUndo()
        delete n.branches[v]
        updateNode(n.id)
        renderProps(true)
        markDirty()
        break
      }
      case 'fc-res-view': {
        const imgRes = collectResources().find((x) => x.id === v)
        if (imgRes && flowBitmap(imgRes.mimeType)) { openImageView(v, b); break }
        api('resource_read', { id: v, maxBytes: 8 * 1024 * 1024 })
          .then((r) => {
            resCache.set(v, { data: r.data, truncated: r.truncated })
            const artifact = collectResources().find((x) => x.id === v)
            const mime = artifact?.mimeType || 'application/octet-stream'
            const payload = { name: artifact?.name || v, mime, size: artifact?.size, artifact, truncated: r.truncated }
            if (/^(text\/|application\/(json|javascript|xml|yaml|toml))/.test(mime)) {
              payload.content = r.data
              payload.encoding = 'base64'
              payload.binary = false
            } else {
              payload.previewData = 'data:' + mime + ';base64,' + r.data
              payload.binary = true
              if (mime.startsWith('image/')) payload.image = payload.previewData
            }
            window.PreviewWorkspace?.open(payload)
            if (bottomOpen && activeTab === 'art') renderBottom()
          })
          .catch((e) => notify('读取资源失败：' + e.message))
        break
      }
      case 'fc-res-download': {
        const r = collectResources().find((x) => x.id === v)
        if (!r) { notify('资源已不在本次运行产物中'); break }
        const cached = resCache.get(v)
        const load = cached && !cached.truncated ? Promise.resolve(cached) : api('resource_read', { id: v, maxBytes: 64 * 1024 * 1024 })
        load
          .then((d) => {
            if (d.truncated) { notify('资源超过 64MB，无法完整下载'); return }
            const url = URL.createObjectURL(new Blob([b64Bytes(d.data)], { type: r.mimeType || 'application/octet-stream' }))
            const link = document.createElement('a')
            link.href = url
            link.download = r.name || r.id
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), 5000)
          })
          .catch((e) => notify('下载失败：' + e.message))
        break
      }
      case 'fc-res-chat': {
        const r = collectResources().find((x) => x.id === v)
        if (!r) { notify('资源已不在本次运行产物中'); break }
        if (typeof attAddArtifact !== 'function') { notify('附件组件不可用'); break }
        api('resource_read', { id: v, maxBytes: 50 * 1024 * 1024 })
          .then(async (d) => {
            if (d.truncated) { notify('资源超过 50MB，无法添加到对话'); return }
            // 复用会话产物加入附件的完整生命周期（在途标记/脱离写回/失败重试）。
            await attAddArtifact({ content: d.data, meta: { encoding: 'base64', name: r.name, mimeType: r.mimeType } })
            notify('已添加到对话附件：' + (r.name || r.id))
          })
          .catch((e) => notify('添加到对话失败：' + e.message))
        break
      }
      case 'fc-stop': stopRun(); break
      case 'fc-histclose': closeHistoryView(); break
      case 'fc-run-view': openHistoryView(v, b); break
      case 'fc-hist-res-view': {
        const list = (histView?.resources || []).filter((x) => flowBitmap(x.mimeType))
        openImageViewList(list, list.findIndex((x) => x.id === v), b)
        break
      }
      case 'fc-hist-res-download': {
        const r = (histView?.resources || []).find((x) => x.id === v)
        if (r) window.ImageViewer?.download?.({ source: 'resource', id: r.id, resource: r, name: r.name || r.id, mimeType: r.mimeType, size: r.size }, { ownerSessionId: flowOwner() })
        else notify('资源不存在')
        break
      }
      case 'fc-imgview-close': closeImageView(); break
      case 'fc-imgview-copy': {
        // 唯一契约：window.ImageActions.copyImage(d, { owner })；画布在顶层，静默调用后由画布内 toast 反馈。
        const d = window.ImageViewer?.descriptorOf?.(imgView)
        const owner = imgView?.ownerSessionId || flowOwner()
        if (!d || typeof window.ImageActions?.copyImage !== 'function') { notify('复制图片失败：图片操作组件未加载'); break }
        Promise.resolve(window.ImageActions.copyImage(d, { owner, silent: true }))
          .then((r) => notify(r?.message || (r?.ok ? '已复制图片' : '复制图片失败')))
          .catch((err) => notify('复制图片失败：' + (err?.message || '未知错误')))
        break
      }
      case 'fc-imgview-chat': {
        const d = window.ImageViewer?.descriptorOf?.(imgView)
        const owner = imgView?.ownerSessionId || flowOwner()
        if (!d || typeof window.ImageActions?.addToInput !== 'function') { notify('添加图片失败：图片操作组件未加载'); break }
        Promise.resolve(window.ImageActions.addToInput(d, { owner, silent: true }))
          .then((r) => {
            notify(r?.message || (r?.ok ? '已添加到对话' : '添加图片失败'))
            if (r?.ok && typeof input !== 'undefined' && input?.focus) input.focus({ preventScroll: true })
          })
          .catch((err) => notify('添加图片失败：' + (err?.message || '未知错误')))
        break
      }
      case 'fc-imgview-download': {
        const d = window.ImageViewer?.descriptorOf?.(imgView)
        if (d) window.ImageViewer.download(d, { ownerSessionId: imgView?.ownerSessionId || flowOwner() })
        break
      }
      case 'fc-close-cancel': q('.fx-closepop').hidden = true; break
      case 'fc-close-discard': q('.fx-closepop').hidden = true; doClose(); break
      case 'fc-close-save':
        q('.fx-closepop').hidden = true
        save().then(() => { if (!isDirty()) doClose() })
        break
    }
  }

  // —— 开关 ——
  function closeCanvas() {
    if (isDirty()) { q('.fx-closepop').hidden = false; icons(q('.fx-closepop')); return }
    doClose()
  }
  function doClose() {
    closeImageView({ restoreFocus: false })
    closeHistoryView({ restoreFocus: false })
    if (wf) viewCache.set(wf.id, { view: { ...view }, sel, viewMode })
    // 运行仍在进行时保留事件订阅，人工等待/完成经全局 toast 提醒，可重开画布处理。
    if (es && !running) { es.close(); es = null }
    dlg.close()
  }
  function openEvents() {
    if (es || typeof EventSource === 'undefined') return
    es = new EventSource('/events')
    es.onmessage = (ev) => {
      let msg
      try { msg = JSON.parse(ev.data) } catch { return }
      if (msg.type !== 'flow_human_waiting' || !running) return
      const payload = msg.payload || {}
      approvalQueue.add(payload)
      humanReq = approvalQueue.current
      log('等待人工确认 · ' + (humanReq?.prompt || humanReq?.nodeId || '') + ' · ' + rejectConsequenceText(humanReq))
      if (dlg.open) {
        bottomOpen = true
        renderBottom()
        renderStatusBadges()
        // 直接定位到等待人工的节点；用户正在输入时不抢焦点/不改选中。
        if (humanReq?.nodeId && nodeById(humanReq.nodeId)) {
          if (!isTyping(document.activeElement)) selectNode(humanReq.nodeId)
          centerOnNode(humanReq.nodeId)
        }
        notify('需要人工确认')
      }
      else if (typeof toast === 'function') toast('工作流等待人工确认，请重新打开画布处理', 15000)
    }
  }
  function blankFlow() {
    return {
      id: 'wf-' + Date.now().toString(36),
      name: '未命名工作流',
      version: 1,
      nodes: [
        { id: 'start', kind: 'start', params: {} },
        { id: 'end', kind: 'end', params: {} },
      ],
      edges: [{ from: 'start', to: 'end' }],
      ui: { pos: { start: { x: 80, y: 140 }, end: { x: 520, y: 140 } } },
    }
  }
  async function openFlowCanvas(workflowId, opts = {}) {
    buildDialog()
    if (dlg.open && wf && (!workflowId || workflowId === wf.id)) {
      if (opts.run) openRunPanel()
      else if (opts.runId) void openHistoryView(opts.runId)
      else if (opts.recovery) void openRecovery()
      else q('.fx-name').focus()
      return
    }
    if (dlg.open && wf && workflowId && workflowId !== wf.id && isDirty()) {
      notify('当前工作流有未保存更改，请先保存或关闭')
      return
    }
    let flows = []
    try { flows = (await api('flow_list')) || [] } catch (e) { notify('读取工作流列表失败：' + e.message) }
    flowIds = flows.map((w) => w.id)
    api('capability_search', { query: '' })
      .then((caps) => { pluginCaps = (caps || []).filter((c) => c.kind === 'node'); if (dlg.open) renderLibrary() })
      .catch(() => { pluginCaps = [] })
    const found = workflowId ? flows.find((w) => w.id === workflowId) : null
    if (workflowId && !found) { notify('工作流 ' + workflowId + ' 不存在，未创建空白工作流'); return }
    wf = found ? clone(found) : blankFlow()
    wf.ui ??= { pos: {} }
    ensurePositions()
    savedJson = JSON.stringify(wf)
    savedAt = found ? Date.now() : 0
    undoStack = []; redoStack = []
    errs = []; runError = ''; runErrNode = ''
    closeImageView({ restoreFocus: false })
    closeHistoryView({ restoreFocus: false })
    if (!running) { runInfo = null; runOutcome = ''; runRejectedNode = ''; clearApprovals(); logs = [] }
    const cached = viewCache.get(wf.id)
    sel = cached?.sel && nodeById(cached.sel) ? cached.sel : null
    view = cached?.view ? { ...cached.view } : { x: 60, y: 60, z: 1 }
    viewMode = cached ? (cached.viewMode || 'custom') : 'edit'
    viewBeforeFit = null
    pending = null
    bottomOpen = running
    activeTab = 'rec'
    closeMenu()
    q('.fx-runpop').hidden = true
    q('.fx-verpop').hidden = true
    q('.fx-recoverpop').hidden = true
    q('.fx-closepop').hidden = true
    renderAll()
    if (!dlg.open) dlg.showModal()
    applyPanels()
    const propsInner = q('.fx-propsinner')
    if (propsInner) propsInner.scrollTop = 0
    openEvents()
    // 对话框显示后舞台才有真实尺寸：无缓存视口时用初始视图（可读编辑或全图），有缓存时重画小地图视口。
    requestAnimationFrame(() => {
      if (!cached) initialView()
      else { applyView(); renderMinimap() }
    })
    void syncWaitingForWorkflow()
    log(found ? '打开工作流 ' + wf.id : '新建工作流 ' + wf.id)
    // 目录「运行」路由到画布时直接打开运行面板（含环境选择与参数输入）。
    if (opts.run) openRunPanel()
    // 会话/目录「运行历史」路由到画布：{ recovery:true, runId? } 打开运行恢复列表或直接只读查看该运行。
    else if (opts.runId) void openHistoryView(opts.runId)
    else if (opts.recovery) void openRecovery()
  }

  window.openFlowCanvas = openFlowCanvas
  // 只读暴露节点类型表，供 views.js 的拓扑缩略图取类型图标/名称。
  window.wyrmFlowKinds = KINDS
})()