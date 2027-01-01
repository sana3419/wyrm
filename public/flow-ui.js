// Wyrm Flow 原生宽画布。独立全屏 dialog（顶层），延续现有 CSS 变量与 icon/esc/btn/api/show/toast。
// 节点库/拖拽/连线/断开/参数/校验/调试/运行/保存/撤销重做/缩放平移/自动布局。
let FC = null // {wf, sel, zoom, pan, undo:[], redo:[], connectFrom}

const NODE_GROUPS = [
  ['逻辑', ['start', 'input', 'output', 'end', 'set', 'if', 'switch', 'loop', 'foreach', 'parallel', 'wait', 'human']],
  ['模型', ['model', 'image', 'video', 'tts', 'asr']],
  ['工具', ['search', 'fetch', 'http', 'subflow']],
  ['代码', ['code']],
]
const KIND_LABEL = { start: '开始', input: '输入', output: '输出', end: '结束', set: '变量', if: 'IF', switch: 'Switch', loop: 'Loop', foreach: 'ForEach', parallel: 'Parallel', wait: '等待', human: '人工', model: 'LLM', image: '图片', video: '视频', tts: '语音', asr: '识别', search: '搜索', fetch: '抓取', http: 'HTTP', code: '代码', subflow: '子流程' }

function fcSnapshot() { FC.undo.push(JSON.stringify(FC.wf)); if (FC.undo.length > 50) FC.undo.shift(); FC.redo = [] }
function fcCommit() { fcRender() }

async function openFlowCanvas(workflowId) {
  let wf = null
  const flows = await api('flow_list').catch(() => [])
  if (workflowId) wf = (flows || []).find((w) => w.id === workflowId)
  if (!wf) wf = { id: 'flow-' + Date.now().toString(36), name: '未命名流程', version: 1, nodes: [{ id: 's', kind: 'start', x: 60, y: 60 }], edges: [] }
  FC = { wf, sel: null, zoom: 1, pan: { x: 0, y: 0 }, undo: [], redo: [], connectFrom: null }
  let dlg = document.querySelector('#flowCanvas')
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'flowCanvas'; document.body.append(dlg) }
  dlg.innerHTML = fcShell()
  if (!dlg.open) dlg.showModal()
  fcBind(dlg)
  fcRender()
}
function apiSync(action) { // flow_list 同步缓存（由 app.js 提供 data.flows）
  return (typeof data !== 'undefined' && data.flows) || []
}

function fcShell() {
  return '<div class="fc-wrap"><div class="fc-head"><button class="fc-back" data-fc="close">← 工作流</button><b class="fc-name">' + esc(FC.wf.name) + '</b><span class="fc-state" id="fcState">草稿</span><span class="grow"></span>' +
    '<button data-fc="undo">撤销</button><button data-fc="redo">重做</button><button data-fc="layout">自动布局</button><button data-fc="validate">验证</button><button data-fc="debug">调试</button><button data-fc="run" class="primary">运行</button><button data-fc="save">保存</button></div>' +
    '<div class="fc-body"><div class="fc-lib"><input id="fcSearch" placeholder="搜索节点">' + NODE_GROUPS.map(([g, ks]) => '<div class="fc-lib-g">' + g + '</div>' + ks.map((k) => '<button class="fc-lib-item" data-add="' + k + '">' + (KIND_LABEL[k] || k) + '</button>').join('')).join('') + '</div>' +
    '<div class="fc-canvas" id="fcCanvas"><svg id="fcEdges"></svg><div id="fcNodes"></div></div>' +
    '<div class="fc-params" id="fcParams"></div></div>' +
    '<div class="fc-bottom" id="fcBottom"></div></div>'
}

function fcBind(dlg) {
  dlg.onclick = async (e) => {
    const add = e.target.closest('[data-add]')
    if (add) { fcSnapshot(); const id = 'n' + (FC.wf.nodes.length + 1) + '-' + Date.now().toString(36).slice(-4); FC.wf.nodes.push({ id, kind: add.dataset.add, x: 120 + (FC.wf.nodes.length % 5) * 180, y: 80 + Math.floor(FC.wf.nodes.length / 5) * 110, params: {} }); FC.sel = id; fcCommit(); return }
    const act = e.target.closest('[data-fc]')?.dataset.fc
    if (!act) return
    if (act === 'close') { dlg.close(); return }
    if (act === 'undo') { if (FC.undo.length) { FC.redo.push(JSON.stringify(FC.wf)); FC.wf = JSON.parse(FC.undo.pop()); fcRender() } return }
    if (act === 'redo') { if (FC.redo.length) { FC.undo.push(JSON.stringify(FC.wf)); FC.wf = JSON.parse(FC.redo.pop()); fcRender() } return }
    if (act === 'layout') { fcAutoLayout(); fcCommit(); return }
    if (act === 'save') { const r = await api('flow_save', { workflow: FC.wf }); document.querySelector('#fcState').textContent = '已保存'; toast('已保存'); return }
    if (act === 'validate') { const r = await api('flow_validate', { workflow: FC.wf }); fcShowBottom(r.errors?.length ? { errors: r.errors } : { ok: true }); return }
    if (act === 'run') { const r = await api('flow_run', { workflow: FC.wf, params: {} }); fcShowBottom(r); return }
    if (act === 'debug') { if (!FC.sel) return toast('先选择节点'); const r = await api('flow_debug', { workflow: FC.wf, nodeId: FC.sel, params: {} }); fcShowBottom(r); return }
  }
  const canvas = dlg.querySelector('#fcCanvas')
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); FC.zoom = Math.min(2, Math.max(0.4, FC.zoom * (e.deltaY < 0 ? 1.1 : 0.9))); fcRender() }, { passive: false })
  canvas.addEventListener('mousedown', (e) => {
    if (e.target.closest('.fc-node') || e.target.closest('.fc-port')) return
    const start = { x: e.clientX, y: e.clientY, pan: { ...FC.pan } }
    const move = (ev) => { FC.pan = { x: start.pan.x + ev.clientX - start.x, y: start.pan.y + ev.clientY - start.y }; fcRender() }
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  })
}

function fcAutoLayout() {
  const indeg = new Map(FC.wf.nodes.map((n) => [n.id, 0]))
  for (const e of FC.wf.edges) indeg.set(e.to, (indeg.get(e.to) || 0) + 1)
  const layer = new Map(); const q = FC.wf.nodes.filter((n) => !indeg.get(n.id)).map((n) => [n.id, 0])
  while (q.length) { const [id, l] = q.shift(); layer.set(id, Math.max(layer.get(id) || 0, l)); for (const e of FC.wf.edges.filter((x) => x.from === id)) q.push([e.to, l + 1]) }
  const byLayer = {}
  for (const n of FC.wf.nodes) { const l = layer.get(n.id) || 0; (byLayer[l] ||= []).push(n) }
  for (const [l, ns] of Object.entries(byLayer)) ns.forEach((n, i) => { n.x = 60 + l * 200; n.y = 60 + i * 110 })
}

function fcRender() {
  const dlg = document.querySelector('#flowCanvas'); if (!dlg || !FC) return
  const nodesEl = dlg.querySelector('#fcNodes'), svg = dlg.querySelector('#fcEdges')
  nodesEl.style.transform = 'translate(' + FC.pan.x + 'px,' + FC.pan.y + 'px) scale(' + FC.zoom + ')'
  svg.style.transform = nodesEl.style.transform
  nodesEl.innerHTML = FC.wf.nodes.map((n) => '<div class="fc-node' + (FC.sel === n.id ? ' sel' : '') + '" data-node="' + n.id + '" style="left:' + n.x + 'px;top:' + n.y + 'px">' +
    '<span class="fc-port in" data-port="in:' + n.id + '"></span><div class="fc-node-t" data-drag="' + n.id + '">' + (KIND_LABEL[n.kind] || n.kind) + '<small>' + n.id + '</small></div><span class="fc-port out" data-port="out:' + n.id + '"></span></div>').join('')
  const pos = (id) => { const n = FC.wf.nodes.find((x) => x.id === id); return n ? { x: n.x + 150, y: n.y + 20, ix: n.x, iy: n.y + 20 } : null }
  svg.innerHTML = FC.wf.edges.map((e, i) => { const a = pos(e.from), b = pos(e.to); if (!a || !b) return ''; return '<path class="fc-edge" data-edge="' + i + '" d="M' + a.x + ' ' + a.y + ' C ' + (a.x + 60) + ' ' + a.y + ' ' + (b.ix - 60) + ' ' + b.iy + ' ' + b.ix + ' ' + b.iy + '" />' }).join('')
  // node drag + select + ports
  nodesEl.querySelectorAll('[data-drag]').forEach((t) => {
    t.onmousedown = (e) => {
      e.stopPropagation(); FC.sel = t.dataset.drag; fcRenderParams()
      const n = FC.wf.nodes.find((x) => x.id === t.dataset.drag); const start = { x: e.clientX, y: e.clientY, nx: n.x, ny: n.y }
      const move = (ev) => { n.x = start.nx + (ev.clientX - start.x) / FC.zoom; n.y = start.ny + (ev.clientY - start.y) / FC.zoom; fcRender() }
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
    }
  })
  nodesEl.querySelectorAll('.fc-port').forEach((p) => {
    p.onclick = (e) => {
      e.stopPropagation(); const [type, id] = p.dataset.port.split(':')
      if (type === 'out') { FC.connectFrom = id; toast('点击目标节点输入端口连线') }
      else if (FC.connectFrom && FC.connectFrom !== id) { fcSnapshot(); FC.wf.edges.push({ from: FC.connectFrom, to: id }); FC.connectFrom = null; fcCommit() }
    }
  })
  svg.querySelectorAll('.fc-edge').forEach((el) => { el.onclick = () => { fcSnapshot(); FC.wf.edges.splice(+el.dataset.edge, 1); fcCommit() } })
  fcRenderParams()
}

function fcRenderParams() {
  const box = document.querySelector('#fcParams'); if (!box || !FC) return
  const n = FC.wf.nodes.find((x) => x.id === FC.sel)
  if (!n) { box.innerHTML = '<p class="hint">选择节点查看参数</p>'; return }
  const P = n.params || {}
  const field = (label, key, val, ta) => '<label>' + label + (ta ? '<textarea data-p="' + key + '" rows="4">' + esc(val ?? '') + '</textarea>' : '<input data-p="' + key + '" value="' + esc(val ?? '') + '">') + '</label>'
  let html = '<div class="fc-p-head"><b>' + (KIND_LABEL[n.kind] || n.kind) + '</b><button data-fcdel="' + n.id + '">删除</button></div>'
  if (n.kind === 'code') html += '<label>语言<select data-p="language"><option value="python"' + (P.language !== 'javascript' ? ' selected' : '') + '>Python</option><option value="javascript"' + (P.language === 'javascript' ? ' selected' : '') + '>JS</option><option value="shell"' + (P.language === 'shell' ? ' selected' : '') + '>Shell</option></select></label>' + field('代码', 'code', P.code, true)
  else if (n.kind === 'if') html += field('条件', 'cond', P.cond)
  else if (n.kind === 'loop') html += field('最大次数', 'max', P.max) + field('退出条件', 'until', P.until)
  else if (n.kind === 'foreach') html += field('集合', 'items', P.items) + field('并发', 'concurrency', P.concurrency)
  else if (n.kind === 'search') html += field('查询', 'query', P.query)
  else if (n.kind === 'fetch' || n.kind === 'http') html += field('URL', 'url', P.url)
  else if (n.kind === 'model' || n.kind === 'image' || n.kind === 'video' || n.kind === 'tts') html += field('提示词', 'prompt', P.prompt, true)
  else if (n.kind === 'set') html += field('值', 'value', P.value)
  else if (n.kind === 'human') html += field('提示', 'prompt', P.prompt)
  html += '<details><summary>高级(params JSON)</summary><textarea data-pjson rows="6">' + esc(JSON.stringify(P, null, 2)) + '</textarea></details>'
  box.innerHTML = html
  box.querySelectorAll('[data-p]').forEach((inp) => { inp.onchange = () => { fcSnapshot(); n.params = n.params || {}; n.params[inp.dataset.p] = inp.value; fcCommit() } })
  const pj = box.querySelector('[data-pjson]'); if (pj) pj.onchange = () => { try { fcSnapshot(); n.params = JSON.parse(pj.value); fcCommit() } catch { toast('JSON 无效') } }
  box.querySelector('[data-fcdel]')?.addEventListener('click', () => { fcSnapshot(); FC.wf.nodes = FC.wf.nodes.filter((x) => x.id !== n.id); FC.wf.edges = FC.wf.edges.filter((e) => e.from !== n.id && e.to !== n.id); FC.sel = null; fcCommit() })
}
function fcShowBottom(r) {
  const box = document.querySelector('#fcBottom'); if (!box) return
  box.innerHTML = '<pre class="output">' + esc(JSON.stringify(r, null, 2)).slice(0, 6000) + '</pre>'
}