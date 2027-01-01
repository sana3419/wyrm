// ── Wyrm Flow 原生宽画布 ─────────────────────────────────────────────────────
// 本文件在 app.js 之前加载（index.html 由主会话接线），函数只在运行期被调用，
// 可安全引用 app.js 全局（esc/icon/btn/ib/api/localIcons/toast/data）。
// 仅暴露 window.openFlowCanvas(workflowId?)；其余全部封闭在 IIFE 内，避免全局冲突。
// 样式全部作用域在 .flowx 全屏 <dialog>（顶层）内，延续 --ink/--muted/--surface/
// --rule/--accent/--ok 变量与深浅主题；提示/浮层都挂在对话框内部，不受顶层遮挡。
;(() => {
  'use strict'

  // —— 节点卡片尺寸（端口坐标依赖常量，CSS 同步固定） ——
  const NW = 180, NH = 88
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
  let logs = [], activeTab = 'rec', bottomOpen = false
  let pluginCaps = [], flowIds = []
  let humanReq = null, humanBusy = false, es = null
  const approvalQueue = new FlowApprovalQueue()
  let lastRunParams = '{}', debugTarget = null
  let edgeFrame = 0, toastTimer = 0
  const viewCache = new Map()   // wfId -> {view, sel}
  const resCache = new Map()    // resId -> {data, truncated, mime}
  let seq = 0

  // —— 小工具 ——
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
    wf.edges.push({ from, to })
    renderEdges()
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
      list.forEach((n, i) => setPos(n.id, 60 + l * 250, 60 + i * 118))
    }
    renderWorld()
    fitView()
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
    for (const [l, list] of rows) list.forEach((n, i) => setPos(n.id, 60 + l * 250, 60 + i * 118))
  }
  function applyView() {
    const world = q('.fx-world'), stage = q('.fx-stage')
    if (!world) return
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`
    stage.style.backgroundSize = `${24 * view.z}px ${24 * view.z}px`
    stage.style.backgroundPosition = `${view.x}px ${view.y}px`
    const zl = q('.fx-zoomlabel')
    if (zl) zl.textContent = Math.round(view.z * 100) + '%'
  }
  function fitView() {
    const stage = q('.fx-stage')
    if (!stage || !wf.nodes.length) { view = { x: 60, y: 60, z: 1 }; applyView(); return }
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
    for (const n of wf.nodes) {
      const p = posOf(n.id)
      x1 = Math.min(x1, p.x); y1 = Math.min(y1, p.y)
      x2 = Math.max(x2, p.x + NW); y2 = Math.max(y2, p.y + NH)
    }
    const sw = stage.clientWidth, sh = stage.clientHeight
    const z = Math.max(0.25, Math.min((sw - 90) / Math.max(x2 - x1, 1), (sh - 90) / Math.max(y2 - y1, 1), 1.25))
    view = { z, x: (sw - (x2 - x1) * z) / 2 - x1 * z, y: (sh - (y2 - y1) * z) / 2 - y1 * z }
    applyView()
  }
  function centerOn(id) {
    const stage = q('.fx-stage'), p = posOf(id)
    view.x = stage.clientWidth / 2 - (p.x + NW / 2) * view.z
    view.y = stage.clientHeight / 2 - (p.y + NH / 2) * view.z
    applyView()
  }
  function zoomAt(factor, cx, cy) {
    const stage = q('.fx-stage'), rect = stage.getBoundingClientRect()
    const px = (cx ?? rect.left + rect.width / 2) - rect.left
    const py = (cy ?? rect.top + rect.height / 2) - rect.top
    const z2 = Math.max(0.25, Math.min(2.5, view.z * factor))
    view.x = px - ((px - view.x) / view.z) * z2
    view.y = py - ((py - view.y) / view.z) * z2
    view.z = z2
    applyView()
  }

  // —— 渲染 ——
  function renderAll() {
    renderTop()
    renderLibrary()
    renderWorld()
    renderProps()
    renderBottom()
    renderUndoBtns()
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
    const pick = { code: p.code ? String(p.code).split('\n')[0] : p.language, if: p.cond, switch: p.value, search: p.query, fetch: p.url, http: (p.method || 'GET') + ' ' + (p.url || ''), model: p.prompt, image: p.prompt, video: p.prompt, tts: p.text, asr: p.audio, wait: p.ms != null ? p.ms + ' ms' : '', subflow: p.workflow, foreach: p.items, set: p.value, output: p.value, end: p.value, human: p.prompt, loop: p.max != null ? '≤ ' + p.max + ' 次' : '', while: p.until, for: p.max != null ? '≤ ' + p.max + ' 次' : '' }[n.kind]
    let s = pick == null ? '' : cut(jstr(pick), 44)
    const kids = (n.body?.nodes?.length || 0) + (n.branches ? Object.values(n.branches).reduce((a, b) => a + (b.nodes?.length || 0), 0) : 0)
    if (kids) s = (s ? s + ' · ' : '') + kids + ' 子节点'
    return s
  }
  const errsOf = (id) => errs.filter((e) => e.node === id)
  function statusOf(id) {
    if (humanReq && humanReq.nodeId === id) return { cls: 'fx-st-wait', icon: 'shield-alert', text: '等待人工' }
    if (runErrNode === id) return { cls: 'fx-st-bad', icon: 'circle-alert', text: '失败' }
    if (running) return { cls: 'fx-st-run', icon: 'loader-circle', text: '运行中' }
    if (runInfo) {
      const done = runInfo.debugId ? runInfo.debugId === id : Object.hasOwn(runInfo.scope?.nodes || {}, id)
      if (done) return { cls: 'fx-st-ok', icon: 'circle-check', text: '已执行' }
      if (!runInfo.debugId) return { cls: 'fx-st-idle', icon: 'minus-circle', text: '未执行' }
    }
    return null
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
    return `<div class="${cls.join(' ')}" data-node="${esc(n.id)}" style="left:${p.x}px;top:${p.y}px" title="${esc(tip)}">
      ${m.noIn ? '' : `<span class="fx-port fx-in ${pending?.to === n.id ? 'fx-armed' : ''}" data-port="in" data-node="${esc(n.id)}" title="输入端口：点击连线"></span>`}
      <div class="fx-card">
        <div class="fx-nhead">${icon(m.icon)}<b class="grow fx-ellipsis">${esc(n.title || m.label)}</b><button type="button" class="fx-ndel" data-a="fc-del" data-v="${esc(n.id)}" title="删除节点">${icon('x')}</button></div>
        <div class="fx-nsub fx-ellipsis">${esc(m.label)} · ${esc(n.id)}</div>
        <div class="fx-nsum fx-ellipsis">${esc(summaryOf(n))}</div>
        <div class="fx-nstat">${ne.length ? `<span class="fx-st-bad">${icon('triangle-alert')}${ne.length} 个问题</span>` : st ? `<span class="${st.cls}">${icon(st.icon)}${esc(st.text)}</span>` : '<span class="fx-st-none"></span>'}</div>
      </div>
      ${m.noOut ? '' : `<span class="fx-port fx-out ${pending?.from === n.id ? 'fx-armed' : ''}" data-port="out" data-node="${esc(n.id)}" title="输出端口：点击后再点目标输入端口"></span>`}
    </div>`
  }
  function renderWorld() {
    const world = q('.fx-world')
    world.querySelectorAll('.fx-node').forEach((el) => el.remove())
    world.insertAdjacentHTML('beforeend', wf.nodes.map(nodeHtml).join(''))
    renderEdges()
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
  }
  function renderStatusBadges() { for (const n of wf.nodes) updateNode(n.id) }
  function edgeD(e) {
    const a = posOf(e.from), b = posOf(e.to)
    const x1 = a.x + NW, y1 = a.y + NH / 2, x2 = b.x, y2 = b.y + NH / 2
    const dx = Math.max(40, Math.min(160, Math.abs(x2 - x1) / 2))
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
  }
  function renderEdges() {
    const g = q('.fx-eg')
    if (!g) return
    g.innerHTML = wf.edges.map((e, i) => {
      const d = edgeD(e)
      return `<g class="fx-edge"><path class="fx-evis" d="${d}" marker-end="url(#fx-arrow)"/><path class="fx-ehit" data-edge="${i}" d="${d}"><title>点击断开 ${esc(e.from)} → ${esc(e.to)}</title></path></g>`
    }).join('')
  }
  function scheduleEdges() {
    if (edgeFrame) return
    edgeFrame = requestAnimationFrame(() => { edgeFrame = 0; renderEdges() })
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
  function renderProps(keepScroll) {
    const box = q('.fx-props')
    const scroll = keepScroll ? box.scrollTop : 0
    const n = sel ? nodeById(sel) : null
    if (!n) {
      box.innerHTML = `<div class="fx-pad">
        <h3>${icon('workflow')}工作流</h3>
        <p class="hint">点击画布中的节点编辑参数；点输出端口再点另一节点输入端口连线；点连线断开。</p>
        <p class="hint">节点 ${wf.nodes.length} · 连线 ${wf.edges.length} · 版本 v${esc(wf.version || 1)}</p>
        <p class="hint">表达式：<code>{{input.x}}</code>、<code>{{nodes.节点ID.outputs.y}}</code>、循环内 <code>{{loop.item}}</code>。</p>
      </div>`
      icons(box)
      return
    }
    const m = metaOf(n.kind)
    const advFields = (m.adv || []).map((fd) => fieldHtml(fd, n.params?.[fd.key])).join('')
    const generic = m.generic ? `<p class="hint">${esc(pluginCaps.find((c) => c.id === n.kind)?.description || m.hint)}</p>` : ''
    box.innerHTML = `<div class="fx-pad">
      <h3>${icon(m.icon)}${esc(m.label)}<small class="grow"></small><button type="button" class="icon" data-a="fc-del" data-v="${esc(n.id)}" title="删除节点">${icon('trash-2')}</button></h3>
      <p class="hint fx-idrow" title="${esc(n.id)}">ID <code>${esc(n.id)}</code></p>
      ${m.hint && !m.generic ? `<p class="hint">${esc(m.hint)}</p>` : generic}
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
      </details>
      <datalist id="fx-flowids">${flowIds.map((fid) => `<option value="${esc(fid)}">`).join('')}</datalist>
    </div>`
    icons(box)
    box.scrollTop = scroll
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
      if (val !== undefined && !Number.isFinite(val)) { notify('请输入数字'); el.value = n.params?.[key] ?? ''; return }
    } else if (fd?.type === 'json' || OBJ_KEYS.has(key)) {
      val = parseLenient(raw)
      if (OBJ_KEYS.has(key) && val !== undefined && (typeof val !== 'object' || val === null) && !isExpr(val)) {
        notify(key + ' 需要 JSON 对象或 {{表达式}}')
        el.value = pretty(n.params?.[key]) || ''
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
    } catch {}
  }

  // —— 底部面板 ——
  const TABS = [['rec', '执行记录'], ['io', '输入输出'], ['log', '日志'], ['err', '错误'], ['art', '产物']]
  function renderBottom() {
    const box = q('.fx-bottom')
    box.classList.toggle('fx-closed', !bottomOpen)
    const counts = { err: errs.length + (runError ? 1 : 0), log: logs.length, art: collectResources().length }
    const tabs = TABS.map(([k, t]) => `<button type="button" class="fx-tab${activeTab === k ? ' active' : ''}" data-a="fc-tab" data-v="${k}">${esc(t)}<small data-tabcount="${k}">${counts[k] || ''}</small></button>`).join('')
    box.innerHTML = `<div class="fx-bottomhead">${tabs}<span class="grow"></span>${running ? `<span class="fx-st-run">${icon('loader-circle')}运行中</span>` : ''}<button type="button" class="icon" data-a="fc-bottom-toggle" title="${bottomOpen ? '收起' : '展开'}底部面板">${icon(bottomOpen ? 'chevron-down' : 'chevron-up')}</button></div>
      ${humanReq ? humanHtml() : ''}
      <div class="fx-bottombody" ${bottomOpen ? '' : 'hidden'}>${bottomContent()}</div>`
    icons(box)
    if (bottomOpen && activeTab === 'log') { const l = q('.fx-loglist'); if (l) l.scrollTop = l.scrollHeight }
  }
  function humanHtml() {
    const total = approvalQueue.length
    const rest = approvalQueue.items.slice(1)
    const restText = rest.length ? ` · 队列剩余 ${rest.length} 项：${rest.map((x) => (x.prompt ? x.prompt + '（' + x.nodeId + '）' : x.nodeId)).join('、')}` : ''
    return `<div class="fx-human">${icon('shield-alert')}<div class="grow"><b>需要人工确认${total > 1 ? ` · 待审批 ${total} 项` : ''}</b><p title="${esc(restText)}">${esc(humanReq.prompt || '请确认是否继续')}（节点 ${esc(humanReq.nodeId)}）${esc(cut(restText, 160))}</p></div>
      <button type="button" class="primary" data-a="fc-human-ok" ${humanBusy ? 'disabled' : ''}>${icon('check')}批准</button>
      <button type="button" class="outline" data-a="fc-human-no" ${humanBusy ? 'disabled' : ''}>${icon('x')}拒绝</button></div>`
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
    if (!runInfo) return '<p class="hint fx-pad">尚未运行。点顶部「运行」执行整个工作流，或选中节点后「调试」单节点。</p>'
    const r = runInfo
    const scopeNodes = r.scope?.nodes || {}
    const rows = wf.nodes.map((n) => {
      const done = r.debugId ? r.debugId === n.id : Object.hasOwn(scopeNodes, n.id)
      if (r.debugId && !done) return ''
      const out = done ? cut(jstr(scopeNodes[n.id]?.outputs), 110) : ''
      return `<button type="button" class="fx-recrow" data-a="fc-locate" data-v="${esc(n.id)}">
        <span class="${done ? 'fx-st-ok' : 'fx-st-idle'}">${icon(done ? 'circle-check' : 'minus-circle')}${done ? '已执行' : '未执行'}</span>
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
  function artifactsHtml() {
    const list = collectResources()
    if (!list.length) return '<p class="hint fx-pad">本次运行暂无产物。图片/语音/视频节点的产物会入资源库并在此列出。</p>'
    return `<div class="fx-pad">${list.map((r) => {
      const kindIcon = r.mimeType.startsWith('image/') ? 'image' : r.mimeType.startsWith('audio/') ? 'volume-2' : r.mimeType.startsWith('video/') ? 'video' : 'file'
      const cached = resCache.get(r.id)
      const preview = cached
        ? r.mimeType.startsWith('image/') ? `<img class="fx-resimg" src="data:${esc(r.mimeType)};base64,${cached.data}" alt="${esc(r.name)}">`
          : r.mimeType.startsWith('audio/') ? `<audio controls src="data:${esc(r.mimeType)};base64,${cached.data}"></audio>` : ''
        : ''
      return `<div class="fx-resrow">
        <div class="row">${icon(kindIcon)}<b class="grow fx-ellipsis">${esc(r.name)}</b><small>${esc(r.kind || '')} · ${((Number(r.size) || 0) / 1024).toFixed(1)} KB${r.sourceNode ? ' · ' + esc(r.sourceNode) : ''}</small>
        ${r.mimeType.startsWith('image/') || r.mimeType.startsWith('audio/') ? `<button type="button" class="outline" data-a="fc-res-view" data-v="${esc(r.id)}">${icon('eye')}查看</button>` : ''}</div>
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
  async function save() {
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
    runError = ''; runErrNode = ''; clearApprovals()
    const debugId = debugTarget
    runInfo = null
    bottomOpen = true; activeTab = 'rec'
    renderTop(); renderBottom(); renderStatusBadges()
    log((debugId ? '调试节点 ' + debugId : '开始运行') + ' · 环境 ' + envLabel(env))
    const t0 = performance.now()
    const { ui, ...runWf } = clone(wf)
    try {
      const r = await api(debugId ? 'flow_debug' : 'flow_run', { workflow: runWf, params, environmentId: env, ...(debugId ? { nodeId: debugId } : {}) })
      runInfo = { ...r, ms: Math.round(performance.now() - t0), params, debugId, env, at: Date.now() }
      const count = Object.keys(r.scope?.nodes || {}).length
      log('运行完成 · ' + count + ' 个节点 · ' + runInfo.ms + ' ms')
      if (dlg.open) { notify(debugId ? '调试完成' : '运行完成'); activeTab = 'rec' }
      else if (typeof toast === 'function') toast('工作流运行完成：' + (wf.name || wf.id))
    } catch (e) {
      if (e.code === 'MEDIA_NOT_CONFIGURED') e.message += '。请打开设置 → 媒体预设，配置 baseUrl、model 与凭据引用；正式模式不会自动模拟。'
      runError = e.message
      runErrNode = allIds().find((nid) => e.message.includes(nid)) || ''
      log('运行失败：' + e.message, 'err')
      if (dlg.open) { activeTab = 'err'; notify('运行失败：' + cut(e.message, 80)) }
      else if (typeof toast === 'function') toast('工作流运行失败：' + cut(e.message, 80), 12000)
    } finally {
      running = false
      clearApprovals()
      if (!dlg.open && es) { es.close(); es = null }
      if (dlg.open) { renderTop(); renderBottom(); renderStatusBadges() }
    }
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
        log('人工' + (approved ? '批准' : '拒绝') + ' · ' + (request.prompt || nodeId))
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
    const labels = { waiting: '等待人工', ready: '待恢复', interrupted: '已中断', failed: '失败' }
    const items = runs.filter((r) => r.workflow?.id === wf.id && labels[r.status])
    listBox.innerHTML =
      `<p class="hint">运行恢复：继续等待人工或已中断的工作流运行，不改变工作流版本；版本回滚请用「版本历史」。</p>` +
      (items.length
        ? items.map((r) => `<div class="fx-verrow"><span class="grow">${hhmm(r.updatedAt || r.createdAt)} · ${esc(labels[r.status])} · ${esc(r.waiting?.nodeId || r.runId)}</span><button type="button" class="outline" data-a="fc-recover-run" data-v="${esc(r.runId)}" title="运行恢复：继续该运行">${icon('play')}继续运行</button></div>`).join('')
        : '<p class="hint">当前工作流没有可恢复的运行。</p>')
    icons(pop)
  }
  async function resumeRun(runId) {
    if (running) return notify('正在运行中，请等待完成')
    try {
      const prior = await api('flow_run_get', { runId })
      if (!prior) throw Error('运行记录不存在')
      q('.fx-recoverpop').hidden = true
      running = true
      runError = ''; runErrNode = ''; clearApprovals(); runInfo = null; debugTarget = null
      lastRunParams = JSON.stringify(prior.params || {})
      bottomOpen = true; activeTab = 'rec'
      renderTop(); renderBottom(); renderStatusBadges()
      log('运行恢复 ' + runId + ' · ' + envLabel(prior.environmentId || 'local'))
      const t0 = performance.now()
      const r = await api('flow_resume', { id: wf.id, runId, params: prior.params || {}, environmentId: prior.environmentId, cwd: prior.cwd })
      runInfo = { ...r, runId, ms: Math.round(performance.now() - t0), params: prior.params || {}, env: prior.environmentId || 'local', at: Date.now(), resumed: true }
      log('运行恢复完成 · ' + runInfo.ms + ' ms')
      notify('运行恢复完成')
    } catch (e) {
      if (e.code === 'MEDIA_NOT_CONFIGURED') e.message += '。请打开设置 → 媒体预设完成配置；正式模式不会自动模拟。'
      runError = e.message
      log('运行恢复失败：' + e.message, 'err')
      notify('运行恢复失败：' + e.message)
    } finally {
      running = false
      clearApprovals()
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
    const stage = q('.fx-stage'), rect = stage.getBoundingClientRect()
    const wx = (clientX - rect.left - view.x) / view.z, wy = (clientY - rect.top - view.y) / view.z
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
    const dr = dlg.getBoundingClientRect(), br = btnEl.getBoundingClientRect()
    menu.style.top = Math.round(br.bottom - dr.top + 6) + 'px'
    menu.style.right = Math.max(8, Math.round(dr.right - br.right)) + 'px'
    menu.hidden = false
    btnEl.setAttribute('aria-expanded', 'true')
    icons(menu)
    menu.querySelector('button')?.focus()
  }

  // —— 对话框构建（一次性） ——
  function buildDialog() {
    if (dlg) return
    injectStyle()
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
              ${btn('fc-save', icon('save') + '<span class="fx-btn-label">保存</span>', 'outline', '', '保存工作流 (Ctrl+S)')}
            </div>
            <div class="fx-tgroup" role="group" aria-label="更多操作">
              <button type="button" class="btn outline fx-morebtn" data-a="fc-more" title="更多操作：导入、导出、版本历史、运行恢复" aria-label="更多操作" aria-haspopup="menu" aria-expanded="false">${icon('ellipsis')}<span class="fx-btn-label">更多</span></button>
            </div>
          </div>
        </header>
        <input type="file" accept="application/json,.json" data-flowfile hidden>
        <div class="fx-main">
          <aside class="fx-lib">
            <div class="fx-libhead"><input type="search" class="fx-libsearch" placeholder="搜索节点…" aria-label="搜索节点"></div>
            <div class="fx-liblist"></div>
          </aside>
          <div class="fx-stage">
            <div class="fx-world">
              <svg class="fx-svg" width="1" height="1" aria-hidden="true">
                <defs><marker id="fx-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--sub)"/></marker></defs>
                <g class="fx-eg"></g>
                <path class="fx-preview" d=""/>
              </svg>
            </div>
            <div class="fx-empty" hidden><p>${icon('mouse-pointer-2')}</p><p>从左侧节点库点击或拖入节点开始编排</p></div>
            <div class="fx-connecthint" hidden></div>
            <div class="fx-tools">
              ${ib('fc-undo', 'undo-2', '撤销 (Ctrl+Z)')}
              ${ib('fc-redo', 'redo-2', '重做 (Ctrl+Shift+Z)')}
              ${ib('fc-layout', 'network', '自动布局')}
              ${ib('fc-fit', 'maximize', '适配画布')}
              ${ib('fc-zoomout', 'zoom-out', '缩小')}
              <span class="fx-zoomlabel">100%</span>
              ${ib('fc-zoomin', 'zoom-in', '放大')}
            </div>
          </div>
          <aside class="fx-props"></aside>
        </div>
        <div class="fx-bottom fx-closed"></div>
      </div>
      <div class="fx-pop fx-menu" role="menu" aria-label="更多操作" hidden>
        <button type="button" role="menuitem" data-a="fc-import"><span>${icon('upload')}<b>导入工作流 JSON</b></span><small>从本地文件载入为新工作流</small></button>
        <button type="button" role="menuitem" data-a="fc-export"><span>${icon('download')}<b>导出工作流 JSON</b></span><small>下载当前画布内容</small></button>
        <div class="fx-menu-sep" role="separator"></div>
        <button type="button" role="menuitem" data-a="fc-versions"><span>${icon('history')}<b>版本历史</b></span><small>版本恢复：回滚到历史版本（生成新版本）</small></button>
        <button type="button" role="menuitem" data-a="fc-recover"><span>${icon('rotate-ccw')}<b>运行恢复</b></span><small>继续等待人工或已中断的运行</small></button>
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
      <div class="fx-toast" role="status"></div>`
    document.body.appendChild(dlg)
    wireEvents()
    icons()
  }

  // —— 事件接线 ——
  function wireEvents() {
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
          try { val = JSON.parse(t.value || '{}') } catch { notify('子节点参数必须是有效 JSON'); t.value = pretty(child.params || {}); return }
          if (!val || typeof val !== 'object' || Array.isArray(val)) { notify('子节点参数必须是 JSON 对象'); t.value = pretty(child.params || {}); return }
          pushUndo()
          child.params = val
          updateNode(n.id)
          markDirty()
        }
      }
    })
    // 单行输入回车即提交（触发 change）
    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.target.classList.contains('fx-name')) { e.target.blur(); return }
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); save(); return }
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopPropagation(); e.shiftKey ? doRedo() : doUndo(); return }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); e.stopPropagation(); doRedo(); return }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel && !isTyping(e.target)) { e.preventDefault(); removeNode(sel) }
    })
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault()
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
      if (e.target.closest('.fx-port') || e.target.closest('.fx-tools') || e.target.closest('button')) return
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
      if (drag.type === 'node') {
        setPos(drag.id, drag.ox + dx / view.z, drag.oy + dy / view.z)
        const el = q(`.fx-node[data-node="${CSS.escape(drag.id)}"]`)
        const p = posOf(drag.id)
        if (el) { el.style.left = p.x + 'px'; el.style.top = p.y + 'px' }
        scheduleEdges()
      } else {
        view.x = drag.ox + dx
        view.y = drag.oy + dy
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
      const rect = stage.getBoundingClientRect()
      addNode(kind, (e.clientX - rect.left - view.x) / view.z - NW / 2, (e.clientY - rect.top - view.y) / view.z - NH / 2)
    })
  }
  function selectNode(id) {
    if (sel === id) { renderProps(); return }
    const prev = sel
    sel = id
    if (prev) updateNode(prev)
    updateNode(id)
    renderProps()
    renderTop()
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
      case 'fc-fit': fitView(); break
      case 'fc-zoomin': zoomAt(1.2); break
      case 'fc-zoomout': zoomAt(1 / 1.2); break
      case 'fc-tab': activeTab = v; bottomOpen = true; renderBottom(); break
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
        api('resource_read', { id: v, maxBytes: 8 * 1024 * 1024 })
          .then((r) => {
            resCache.set(v, { data: r.data, truncated: r.truncated })
            if (bottomOpen && activeTab === 'art') renderBottom()
          })
          .catch((e) => notify('读取资源失败：' + e.message))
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
    if (wf) viewCache.set(wf.id, { view: { ...view }, sel })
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
      log('等待人工确认 · ' + (humanReq?.prompt || humanReq?.nodeId || ''))
      if (dlg.open) { bottomOpen = true; renderBottom(); renderStatusBadges(); notify('需要人工确认') }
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
  async function openFlowCanvas(workflowId) {
    buildDialog()
    if (dlg.open && wf && (!workflowId || workflowId === wf.id)) { q('.fx-name').focus(); return }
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
    if (!running) { runInfo = null; clearApprovals(); logs = [] }
    const cached = viewCache.get(wf.id)
    sel = cached?.sel && nodeById(cached.sel) ? cached.sel : null
    view = cached?.view ? { ...cached.view } : { x: 60, y: 60, z: 1 }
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
    openEvents()
    if (!cached) requestAnimationFrame(fitView)
    log(found ? '打开工作流 ' + wf.id : '新建工作流 ' + wf.id)
  }

  // —— 样式（一次性注入，全部作用域在 .flowx 内） ——
  function injectStyle() {
    if (document.getElementById('fx-style')) return
    const st = document.createElement('style')
    st.id = 'fx-style'
    st.textContent = `
.flowx { --fx-bad: #bc3746; --fx-warn: #b47d16;
  position: fixed; inset: 0; width: 100%; height: 100dvh; max-width: 100%; max-height: 100%;
  margin: 0; padding: 0; border: 0; border-radius: 0; overflow: hidden;
  background: var(--bg); color: var(--ink); }
.flowx::backdrop { background: var(--bg); }
:root[data-theme="dark"] .flowx { --fx-bad: #ff9da8; --fx-warn: #ffce8a; }
.flowx * { box-sizing: border-box; }
.flowx .grow { flex: 1; min-width: 0; }
.flowx .row { display: flex; align-items: center; gap: 8px; }
.flowx .hint { font-size: 12.5px; color: var(--muted); margin: 8px 0; overflow-wrap: anywhere; }
.flowx .fx-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.flowx .fx-pad { padding: 12px 14px; }
.flowx .fx-wide { width: 100%; }
.flowx .fx-bad-text { color: var(--fx-bad); }
.flowx code { background: var(--inline-code-bg); border-radius: 4px; padding: 1px 5px; font-size: 12px; }
.flowx h3, .flowx h4 { display: flex; align-items: center; gap: 7px; font-size: 14px; margin: 0 0 6px; }
.flowx h4 small { color: var(--muted); font-weight: 400; margin-left: auto; font-size: 11px; }
.flowx label { display: flex; align-items: baseline; gap: 6px; margin: 11px 0 4px; font-size: 12.5px; }
.flowx label small { color: var(--sub); font-size: 11px; }
.flowx input:not([type=checkbox]), .flowx select, .flowx textarea {
  display: block; width: 100%; border: 1px solid var(--rule); border-radius: 8px;
  padding: 7px 9px; background: var(--surface); color: var(--ink); outline-color: var(--accent); font: inherit; font-size: 13px; }
.flowx textarea { resize: vertical; }
.flowx .fx-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.5; }
.flowx .fx-codeblock { min-height: 150px; }
.flowx .primary { background: var(--accent); color: #fff; }
.flowx .primary:hover { background: color-mix(in srgb, var(--accent) 88%, black); }
.flowx .outline { border: 1px solid var(--rule); background: var(--surface); }
.flowx .outline:hover { border-color: var(--accent); color: var(--accent); }
.flowx button.icon { padding: 5px; color: var(--muted); }
.flowx button.icon:hover { color: var(--ink); }
.fx-shell { display: grid; grid-template-rows: 50px minmax(0, 1fr) auto; height: 100%; }
.fx-top { display: flex; align-items: center; gap: 10px; padding: 0 12px; border-bottom: 1px solid var(--rule); background: var(--surface); min-width: 0; }
.fx-top .fx-back { color: var(--muted); flex: none; }
.fx-top .fx-back:hover { color: var(--ink); }
.fx-title { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 8px; }
.fx-top .fx-name { flex: 1 1 160px; width: auto; min-width: 110px; max-width: 260px; font-weight: 600; border-color: transparent; background: transparent; }
.fx-top .fx-name:hover, .fx-top .fx-name:focus { border-color: var(--rule); background: var(--surface); }
.fx-top button { flex: none; font-size: 13px; }
.fx-topgroups { display: flex; align-items: center; gap: 8px; flex: none; }
.fx-tgroup { display: flex; align-items: center; gap: 6px; flex: none; }
.fx-tgroup + .fx-tgroup { padding-left: 8px; border-left: 1px solid var(--rule); }
.fx-saved { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); flex: none; white-space: nowrap; }
.fx-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
.fx-dot-ok { background: var(--ok); }
.fx-dot-warn { background: var(--fx-warn); }
.fx-main { display: grid; grid-template-columns: 226px minmax(0, 1fr) 308px; min-height: 0; }
.fx-lib { border-right: 1px solid var(--rule); background: var(--surface); display: flex; flex-direction: column; min-height: 0; }
.fx-libhead { padding: 10px 10px 6px; }
.fx-liblist { overflow-y: auto; padding: 0 8px 14px; scrollbar-width: thin; }
.fx-libgroup { font-size: 11px; color: var(--sub); margin: 12px 4px 4px; letter-spacing: 1px; }
.fx-libitem { display: flex; width: 100%; text-align: left; gap: 8px; padding: 7px 8px; border-radius: 8px; font-size: 13px; cursor: grab; }
.fx-libitem small { color: var(--sub); font-size: 10.5px; max-width: 74px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fx-libitem svg { width: 15px; height: 15px; color: var(--muted); }
.fx-libitem:hover svg { color: var(--accent); }
.fx-libentry { margin: 2px 0 4px; }
.fx-libmodes { display: flex; flex-wrap: wrap; gap: 4px; padding: 2px 4px 6px 28px; }
.fx-libmodes button { font-size: 11.5px; padding: 2px 7px; border-radius: 6px; border: 1px solid var(--rule); color: var(--muted); background: var(--surface); }
.fx-libmodes button:hover { color: var(--ink); border-color: var(--accent); }
.fx-libmodes button.active { color: var(--accent); border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--surface)); }
.fx-stage { position: relative; overflow: hidden; min-width: 0; min-height: 0; touch-action: none;
  background-image: radial-gradient(circle, var(--rule) 1px, transparent 1px); background-size: 24px 24px; cursor: default; }
.fx-world { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
.fx-svg { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
.fx-evis { fill: none; stroke: var(--sub); stroke-width: 1.7; pointer-events: none; }
.fx-ehit { fill: none; stroke: transparent; stroke-width: 16; pointer-events: stroke; cursor: pointer; }
.fx-edge:hover .fx-evis { stroke: var(--fx-bad); stroke-dasharray: 5 3; }
.fx-preview { fill: none; stroke: var(--accent); stroke-width: 1.8; stroke-dasharray: 6 4; pointer-events: none; }
.fx-node { position: absolute; width: ${NW}px; height: ${NH}px; cursor: grab; user-select: none; }
.fx-node:active { cursor: grabbing; }
.fx-card { height: 100%; background: var(--surface); border: 1px solid var(--rule); border-radius: 10px;
  padding: 7px 9px 6px; display: flex; flex-direction: column; gap: 2px; overflow: hidden;
  box-shadow: 0 1px 4px #18102b14; }
.fx-node.fx-sel .fx-card { border-color: var(--accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 30%, transparent); }
.fx-node.fx-err .fx-card { border-color: var(--fx-bad); box-shadow: 0 0 0 2px color-mix(in srgb, var(--fx-bad) 26%, transparent); }
.fx-node.fx-running .fx-card { border-color: color-mix(in srgb, var(--accent) 55%, var(--rule)); }
.fx-node.fx-armed-node .fx-card { border-color: var(--accent); }
.fx-nhead { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.fx-nhead svg { width: 15px; height: 15px; color: var(--accent); flex: none; }
.fx-nhead b { font-weight: 600; }
.fx-ndel { padding: 2px; color: var(--sub); opacity: 0; flex: none; }
.fx-ndel svg { width: 13px; height: 13px; color: inherit; }
.fx-node:hover .fx-ndel, .fx-node.fx-sel .fx-ndel { opacity: 1; }
.fx-ndel:hover { color: var(--fx-bad); }
.fx-nsub { font-size: 10.5px; color: var(--sub); }
.fx-nsum { font-size: 11.5px; color: var(--muted); min-height: 15px; }
.fx-nstat { font-size: 11px; margin-top: auto; }
.fx-nstat span { display: inline-flex; align-items: center; gap: 4px; }
.fx-nstat svg { width: 12px; height: 12px; }
.fx-st-ok { color: var(--ok); display: inline-flex; align-items: center; gap: 4px; }
.fx-st-bad { color: var(--fx-bad); display: inline-flex; align-items: center; gap: 4px; }
.fx-st-run { color: var(--accent); display: inline-flex; align-items: center; gap: 5px; }
.fx-st-wait { color: var(--fx-warn); display: inline-flex; align-items: center; gap: 4px; }
.fx-st-idle { color: var(--sub); display: inline-flex; align-items: center; gap: 4px; }
.fx-port { position: absolute; top: 50%; margin-top: -7px; width: 14px; height: 14px; border-radius: 50%;
  background: var(--surface); border: 2px solid var(--sub); cursor: crosshair; z-index: 2; }
.fx-port:hover { border-color: var(--accent); transform: scale(1.2); }
.fx-in { left: -7px; }
.fx-out { right: -7px; }
.fx-port.fx-armed { background: var(--accent); border-color: var(--accent); }
.fx-connecting .fx-port { border-color: var(--accent); }
.fx-empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; color: var(--sub); pointer-events: none; font-size: 13px; }
.fx-empty svg { width: 26px; height: 26px; }
.fx-connecthint { position: absolute; top: 10px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 7px;
  background: var(--surface); border: 1px solid var(--accent); color: var(--ink); border-radius: 9px; padding: 6px 12px; font-size: 12.5px;
  box-shadow: 0 4px 16px #18102b22; pointer-events: none; max-width: 90%; }
.fx-connecthint svg { width: 14px; height: 14px; color: var(--accent); }
.fx-tools { position: absolute; left: 10px; bottom: 10px; display: flex; align-items: center; gap: 2px;
  background: var(--surface); border: 1px solid var(--rule); border-radius: 10px; padding: 3px 6px; box-shadow: 0 3px 12px #18102b1c; }
.fx-zoomlabel { font-size: 11.5px; color: var(--muted); min-width: 40px; text-align: center; }
.fx-props { border-left: 1px solid var(--rule); background: var(--surface); overflow-y: auto; min-height: 0; scrollbar-width: thin; }
.fx-props h3 small { margin-left: auto; }
.fx-idrow code { font-size: 11px; }
.fx-adv { margin-top: 14px; border-top: 1px solid var(--rule); padding-top: 8px; }
.fx-adv summary { display: flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--muted); cursor: pointer; }
.fx-adv[open] summary svg { transform: rotate(90deg); }
.fx-adv summary svg { width: 13px; height: 13px; transition: transform var(--dur-1, 120ms); }
.fx-nest { margin: 12px 0; border: 1px solid var(--rule); border-radius: 10px; padding: 9px 10px; background: color-mix(in srgb, var(--surface) 92%, var(--bg)); }
.fx-nestwrap { position: relative; }
.fx-casedel { position: absolute; top: 8px; right: 8px; }
.fx-child { border: 1px solid var(--rule); border-radius: 8px; padding: 6px 7px; margin: 7px 0; background: var(--surface); }
.fx-childhead { display: flex; align-items: center; gap: 5px; margin-bottom: 5px; }
.fx-childhead select { width: auto; flex: none; max-width: 120px; padding: 4px 6px; font-size: 12px; }
.fx-childhead button { padding: 3px; }
.fx-childhead svg { width: 13px; height: 13px; }
.fx-cid { font-size: 10.5px; color: var(--sub); }
.fx-child textarea { font-size: 11.5px; }
.fx-addcase { display: flex; gap: 6px; margin: 8px 0; }
.fx-addcase input { flex: 1; }
.fx-addcase button { flex: none; font-size: 12.5px; }
.fx-bottom { border-top: 1px solid var(--rule); background: var(--surface); }
.fx-bottomhead { display: flex; align-items: center; gap: 3px; padding: 3px 8px; }
.fx-tab { font-size: 12.5px; padding: 5px 9px; border-radius: 7px; color: var(--muted); }
.fx-tab.active { color: var(--accent); background: var(--soft); }
.fx-tab small { font-size: 10.5px; color: var(--sub); }
.fx-tab.active small { color: var(--accent); }
.fx-bottombody { max-height: 224px; overflow-y: auto; scrollbar-width: thin; border-top: 1px solid var(--rule); }
.fx-bottom.fx-closed .fx-bottombody { display: none; }
.fx-pre { background: var(--inline-code-bg); border-radius: 8px; padding: 8px 10px; font-size: 11.5px; overflow-x: auto; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow-y: auto; margin: 4px 0 10px; }
.fx-recrow { display: flex; width: 100%; align-items: center; gap: 9px; text-align: left; padding: 6px 8px; border-radius: 8px; font-size: 12.5px; }
.fx-recrow small { color: var(--sub); }
.fx-recout { color: var(--muted); font-size: 11.5px; }
.fx-loglist { padding: 6px 12px; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11.5px; }
.fx-logrow { display: flex; gap: 9px; padding: 1.5px 0; }
.fx-logrow span { color: var(--sub); flex: none; }
.fx-errrow { display: flex; width: 100%; align-items: flex-start; gap: 8px; text-align: left; padding: 6px 8px; border-radius: 8px; font-size: 12.5px; color: var(--fx-bad); }
.fx-errrow svg { width: 14px; height: 14px; flex: none; margin-top: 2px; }
.fx-human { display: flex; align-items: center; gap: 10px; padding: 8px 14px; border-top: 1px solid var(--rule);
  background: color-mix(in srgb, var(--fx-warn) 9%, var(--surface)); font-size: 13px; }
.fx-human > svg { width: 17px; height: 17px; color: var(--fx-warn); flex: none; }
.fx-human p { margin: 2px 0 0; font-size: 12px; color: var(--muted); }
.fx-human button { flex: none; font-size: 12.5px; }
.fx-resrow { border: 1px solid var(--rule); border-radius: 9px; padding: 8px 10px; margin: 7px 0; font-size: 12.5px; }
.fx-resrow small { color: var(--sub); }
.fx-resimg { max-height: 170px; max-width: 100%; border-radius: 7px; margin-top: 7px; display: block; }
.fx-resrow audio { width: 100%; margin-top: 7px; height: 32px; }
.fx-pop { position: absolute; top: 58px; right: 14px; width: min(342px, calc(100% - 24px)); max-width: calc(100% - 24px); max-height: calc(100% - 80px); overflow-y: auto;
  background: var(--surface); border: 1px solid var(--rule); border-radius: 13px; padding: 14px 16px; z-index: 40;
  box-shadow: 0 14px 44px #18102b3a; scrollbar-width: thin; }
.fx-menu { width: auto; min-width: 220px; max-width: min(300px, calc(100% - 24px)); padding: 6px; }
.fx-menu button { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; width: 100%; text-align: left; padding: 8px 10px; border-radius: 8px; font-size: 13px; color: var(--ink); }
.fx-menu button:hover, .fx-menu button:focus-visible { background: var(--soft); }
.fx-menu button > span { display: flex; align-items: center; gap: 8px; font-weight: 500; }
.fx-menu button svg { width: 15px; height: 15px; color: var(--muted); flex: none; }
.fx-menu button small { font-size: 11.5px; color: var(--muted); padding-left: 23px; white-space: normal; }
.fx-menu-sep { height: 1px; background: var(--rule); margin: 5px 4px; }
.fx-pop h4 { font-size: 14px; margin-bottom: 8px; }
.fx-popbtns { justify-content: flex-end; margin-top: 12px; }
.fx-verrow { display: flex; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--rule); font-size: 12.5px; }
.fx-verrow button { flex: none; font-size: 12px; padding: 4px 8px; }
.fx-closepop { left: 50%; right: auto; transform: translateX(-50%); top: 34%; }
.fx-toast { position: absolute; left: 50%; bottom: 22px; transform: translateX(-50%); background: #2f3041; color: #fff;
  padding: 9px 16px; border-radius: 9px; font-size: 13px; display: none; z-index: 60; max-width: 80%; }
@media (max-width: 1120px) {
  .fx-main { grid-template-columns: 200px minmax(0, 1fr) 280px; }
  .fx-top { gap: 8px; padding: 0 10px; }
  .fx-top .fx-btn-label { display: none; }
  .fx-top .btn { padding: 6px 9px; }
}
@media (max-width: 980px) {
  .fx-main { grid-template-columns: 172px minmax(0, 1fr) 240px; }
  .fx-top .fx-name { min-width: 96px; }
  .fx-saved-text { display: none; }
  .fx-libmodes { padding-left: 4px; }
}
`
    document.head.appendChild(st)
  }

  window.openFlowCanvas = openFlowCanvas
})()