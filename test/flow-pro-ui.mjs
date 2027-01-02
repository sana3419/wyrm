// Flow Pro UI 静态契约测试：flow-ui.js / flow-pro.css 的关键体验约束。
// 真实浏览器行为验收见 test/flow-pro-e2e.mjs（无头 Chrome + 隔离 Host + 端口 4630–4639）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const flow = read('public/flow-ui.js')
const pro = read('public/flow-pro.css')

test('Flow Pro CSS follows app light/dark tokens and recolors edges/markers', () => {
  assert.match(pro, /--fx-tone-bg: var\(--bg\)/)
  assert.match(pro, /\.flowx \{[\s\S]*?--bg: var\(--fx-tone-bg\)/)
  assert.match(pro, /\.flowx \{[\s\S]*?--ink: var\(--fx-tone-ink\)/)
  assert.match(pro, /:root\[data-theme="dark"\] \.flowx \{[\s\S]*?--fx-bad: #ff9da8/)
  assert.match(pro, /\.flowx::backdrop \{ background: #f2f3f5; \}/)
  assert.match(pro, /:root\[data-theme="dark"\] \.flowx::backdrop \{ background: #141518; \}/)
  assert.match(pro, /\.flowx \.fx-evis \{ stroke: var\(--fx-edge\)/)
  assert.match(pro, /\.fx-marker-ok \{ fill: var\(--ok\)/)
  assert.match(flow, /class="fx-marker-ok"/)
  assert.match(flow, /class="fx-marker-bad"/)
})

test('全图能看全 + 初始编辑可读：全图 fit 不设可读下限，编辑视图用可读下限并可切换', () => {
  assert.match(flow, /const READABLE_MIN_ZOOM = 0\.8/)
  assert.match(flow, /const FIT_MIN_ZOOM = 0\.25/)
  // 全图：直接用 fitZoom，不再 Math.max(READABLE_MIN_ZOOM, fit)
  assert.match(flow, /function fitAllView\(\) \{[\s\S]*?const z = fitZoom\(\)/)
  assert.doesNotMatch(flow, /const z = Math\.max\(READABLE_MIN_ZOOM, fit\)/)
  // 编辑视图：可读下限 + 聚焦节点
  assert.match(flow, /function fitEditView\(focusId\)/)
  assert.match(flow, /const z = READABLE_MIN_ZOOM/)
  // 初始：fit 达到可读下限则全图，否则可读编辑
  assert.match(flow, /function initialView\(\) \{\s*if \(fitZoom\(\) >= READABLE_MIN_ZOOM\) fitAllView\(\)\s*else fitEditView\(sel\)/)
  // 全图 ↔ 上次视口切换 + 回到选择 + 定位执行节点
  assert.match(flow, /case 'fc-fit':\s*if \(viewMode === 'all' && viewBeforeFit\)/)
  assert.match(flow, /case 'fc-sel':/)
  assert.match(flow, /case 'fc-runlocate':/)
  assert.match(flow, /function execTarget\(\)/)
  assert.match(flow, /function allNodesVisible\(\)/)
  assert.match(flow, /class="fx-viewhint"/)
})

test('语义缩放：缩小先隐藏次要操作，再简化摘要，保留类型/名称/状态', () => {
  assert.match(flow, /const SEMANTIC_FAR = 0\.65/)
  assert.match(flow, /const SEMANTIC_TINY = 0\.45/)
  assert.match(flow, /stage\.classList\.toggle\('fx-zoom-far', view\.z < SEMANTIC_FAR\)/)
  assert.match(flow, /stage\.classList\.toggle\('fx-zoom-tiny', view\.z < SEMANTIC_TINY\)/)
  assert.match(pro, /\.fx-stage\.fx-zoom-far \.fx-actions \{ display: none; \}/)
  assert.match(pro, /\.fx-stage\.fx-zoom-tiny \.fx-nsum,/)
  assert.match(pro, /\.fx-stage\.fx-zoom-tiny \.fx-tag-model,/)
  assert.match(pro, /\.fx-stage\.fx-zoom-tiny \.fx-nfoot \{ display: none; \}/)
})

test('Both side panels collapse; properties widen only after selecting a node', () => {
  assert.match(flow, /case 'fc-lib-toggle': panels\.lib = !panels\.lib; applyPanels\(\)/)
  assert.match(flow, /case 'fc-props-toggle': panels\.props = !panels\.props; applyPanels\(\)/)
  assert.match(flow, /case 'fc-props-wide': panels\.wide = !panels\.wide; applyPanels\(\)/)
  assert.match(flow, /function applyPanels\(\)/)
  assert.match(flow, /const wide = panels\.wide && panels\.props && !!sel/)
  assert.match(flow, /fx-reopen-lib/)
  assert.match(flow, /fx-reopen-props/)
  assert.match(flow, /fx-propsbar/)
  assert.match(flow, /fx-propsinner/)
  assert.match(pro, /\.fx-main\.fx-lib-collapsed \{ --fx-lib-w: 0px; \}/)
  assert.match(pro, /\.fx-main\.fx-props-collapsed \{ --fx-props-w: 0px; \}/)
  assert.match(pro, /\.fx-main\.fx-props-wide \{ --fx-props-w: clamp\(360px, calc\(var\(--ui-vw\) \* 0\.4\), 460px\); \}/)
  assert.match(pro, /\.fx-main > \.fx-lib \{ grid-column: 1; \}/)
  assert.match(pro, /\.fx-main > \.fx-stage \{ grid-column: 2; \}/)
  assert.match(pro, /\.fx-main > \.fx-props \{ grid-column: 3; \}/)
})

test('Node card hierarchy: readable type/title/summary, actions compact at rest', () => {
  assert.match(flow, /const typeLabel = typeTag === n\.kind \? m\.label : typeTag/)
  assert.match(flow, /<span class="fx-act-label">单跑<\/span>/)
  assert.match(flow, /<span class="fx-act-label">续跑<\/span>/)
  assert.match(flow, /aria-label="展开节点属性"/)
  assert.match(pro, /\.fx-nhead b \{ font-size: 13\.5px/)
  assert.match(pro, /\.fx-nsum \{ font-size: 12px/)
  assert.match(pro, /\.fx-node-status \{[\s\S]*?font-size: 10\.5px/)
  assert.match(pro, /\.fx-nodeact \.fx-act-label \{ display: none; \}/)
  assert.match(pro, /\.fx-node\.fx-sel \.fx-nodeact \.fx-act-label/)
})

test('Ctrl+S commits focused field before saving; invalid uncommitted JSON is kept, never lost', () => {
  assert.match(flow, /function commitActiveEdit\(\)/)
  assert.match(flow, /function applyPendingFullJson\(\)/)
  assert.match(flow, /function invalidJsonField\(\)/)
  assert.match(flow, /if \(mod && e\.key\.toLowerCase\(\) === 's'\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); if \(commitActiveEdit\(\)\) save\(\); return \}/)
  assert.match(flow, /async function save\(\) \{\s*const pendingErr = applyPendingFullJson\(\)\s*if \(pendingErr\) \{ notify\(pendingErr\); return \}\s*const badField = invalidJsonField\(\)\s*if \(badField\) \{ notify\(badField\); return \}/)
  assert.match(flow, /已保留输入，未保存/)
  // 输入框内保留原生文本撤销/重做
  assert.match(flow, /if \(mod && e\.key\.toLowerCase\(\) === 'z'\) \{\s*if \(isTyping\(e\.target\)\) return/)
  assert.match(flow, /if \(mod && e\.key\.toLowerCase\(\) === 'y'\) \{\s*if \(isTyping\(e\.target\)\) return/)
})

test('Undo/redo and saves keep selection, props tab and scroll context', () => {
  assert.match(flow, /function renderAll\(\) \{[\s\S]*?renderProps\(true\)/)
  assert.match(flow, /if \(sel === id\) \{ renderProps\(true\); return \}/)
  assert.match(flow, /const box = q\('\.fx-propsinner'\)/)
  assert.match(flow, /const scroll = keepScroll \? box\.scrollTop : 0/)
})

test('Minimap guards wf before init and supports drag navigation', () => {
  assert.match(flow, /const MINI_W = 140, MINI_H = 90/)
  assert.match(flow, /if \(!box \|\| !stage \|\| !wf\) return/)
  assert.match(flow, /if \(sw > 0 && sh > 0\) \{/)
  assert.match(flow, /minimap\?\.addEventListener\('pointerdown'/)
  assert.match(flow, /minimap\?\.addEventListener\('pointermove'/)
  assert.match(flow, /minimap\.setPointerCapture\(e\.pointerId\)/)
  assert.match(flow, /e\.target\.closest\('\.fx-minimap'\)/)
  assert.match(flow, /if \(!dlg\.open\) dlg\.showModal\(\)[\s\S]*?requestAnimationFrame\(\(\) => \{[\s\S]*?initialView\(\)/)
  assert.match(flow, /else \{ applyView\(\); renderMinimap\(\) \}/)
})

test('Rejected/cancelled are distinct terminal states, never shown as completed', () => {
  assert.match(flow, /function classifyRunError\(e, humanNode\)/)
  assert.match(flow, /code === 'EHUMANREJECTED'/)
  assert.match(flow, /code === 'ECANCELLED'/)
  assert.match(flow, /rejected: '已拒绝', cancelled: '已取消'/)
  assert.match(flow, /data-run-outcome="\$\{state\}"/)
  assert.match(flow, /fx-st-rejected/)
  assert.match(flow, /runOutcome === 'rejected'/)
  assert.match(flow, /运行已被拒绝/)
  assert.match(flow, /运行已取消/)
  assert.match(pro, /\.fx-st-rejected \{ color: var\(--fx-bad\)/)
  assert.match(pro, /\.fx-st-cancel \{ color: var\(--muted\)/)
})

test('Recovery uses independent runId/sessionId/workflowId fields and never resumes rejected runs', () => {
  assert.match(flow, /const items = runs\.filter\(\(r\) => \(r\.workflowId \|\| r\.workflow\?\.id\) === wf\.id && labels\[r\.status\]\)/)
  assert.match(flow, /const resumable = new Set\(\['waiting', 'ready', 'interrupted', 'failed'\]\)/)
  assert.match(flow, /if \(prior\.status === 'rejected'\) \{ notify\('该运行已被拒绝，不能恢复'\); return \}/)
  // 恢复开始时固定归属：优先运行记录自身归属（旧记录回落 owner），无归属才用当前上下文；请求带固定 owner 而非当前新会话。
  assert.match(flow, /owner = prior\.sessionId \?\? prior\.owner \?\? context\?\.sessionId \?\? ''/)
  assert.match(flow, /const workflowId = prior\.workflowId \?\? prior\.workflow\?\.id \?\? wf\.id/)
  assert.match(flow, /api\('flow_resume', \{\s*\.\.\.\(owner \? \{ id: owner \} : \{\}\),\s*runId,/)
  // 活动等待并入时从权威 waiting/waitingAll 回填审批；ENOTRESUMABLE 按 runId 重读真实终态，不误报失败。
  assert.match(flow, /if \(priorItems\.length\) setApprovalItems\(priorItems, runId\)/)
  assert.match(flow, /const notResumable = e\?\.code === 'ENOTRESUMABLE'/)
  assert.match(flow, /runInfo = runRecordToInfo\(rec, runId, prior\)/)
  assert.match(flow, /运行恢复按该次运行的快照继续/)
})

test('Human approval shows consequence only from payload policy; neutral fallback otherwise', () => {
  assert.match(flow, /function rejectPolicyOf\(item\)/)
  assert.match(flow, /item\.rejectStops === true/)
  assert.match(flow, /item\.onReject \|\| item\.rejectPolicy \|\| item\.policy\?\.onReject/)
  assert.match(flow, /拒绝后的影响由工作流定义决定。/)
  assert.match(flow, /function humanHtml\(\)[\s\S]*?rejectConsequenceText\(humanReq\)/)
})

test('Selected node stays visible after panel/window resize with minimal pan; toast avoids minimap', () => {
  assert.match(flow, /function ensureSelectedVisible\(\)/)
  assert.match(flow, /const margin = 16/)
  assert.match(flow, /if \(!dx && !dy\) return false/)
  assert.match(flow, /if \(changed\) ensureSelectedVisible\(\)/)
  assert.match(flow, /renderMinimap\(\)\s*if \(dlg\?\.open\) ensureSelectedVisible\(\)/)
  // toast 移入舞台内，不遮挡右下角小地图
  assert.match(flow, /<div class="fx-minimap"[\s\S]*?<\/div>\s*<div class="fx-toast" role="status"><\/div>\s*<\/div>/)
  assert.match(pro, /\.flowx \.fx-stage > \.fx-toast \{[\s\S]*?right: 168px;[\s\S]*?bottom: calc\(10px \+ var\(--fx-tools-h, 36px\) \+ 8px\);/)
})

test('120% UI scale: pointer math divides by measured layout zoom; effective-width breakpoints via data-ui-le*', () => {
  assert.match(flow, /const layoutZoom = \(el\) => \{/)
  assert.match(flow, /const stageZoom = \(stage = q\('\.fx-stage'\)\) => layoutZoom\(stage\)/)
  // 拖动/平移/缩放/连线预览/拖入/最小平移/弹层定位均按 Z 换算
  assert.match(flow, /setPos\(drag\.id, drag\.ox \+ dx \/ Z \/ view\.z, drag\.oy \+ dy \/ Z \/ view\.z\)/)
  assert.match(flow, /view\.x = drag\.ox \+ dx \/ Z/)
  assert.match(flow, /const px = \(\(cx \?\? rect\.left \+ rect\.width \/ 2\) - rect\.left\) \/ Z/)
  assert.match(flow, /const wx = \(\(clientX - rect\.left\) \/ Z - view\.x\) \/ view\.z/)
  assert.match(flow, /addNode\(kind, \(\(e\.clientX - rect\.left\) \/ Z - view\.x\) \/ view\.z/)
  assert.match(flow, /view\.x \+= dx \/ Z/)
  assert.match(flow, /menu\.style\.top = Math\.round\(\(br\.bottom - dr\.top\) \/ Z \+ 6\)/)
  // 不读 --ui-scale 二次相乘；不重复给 Flow 加 zoom
  assert.doesNotMatch(flow, /--ui-scale/)
  assert.doesNotMatch(pro, /\.flowx \{[^}]*zoom:/)
  assert.doesNotMatch(pro, /container-type/)
  // 有效宽度断点走 A 的 :root[data-ui-le*]
  assert.match(pro, /:root\[data-ui-le1120\] \.flowx \.fx-main \{ --fx-lib-base: 200px; --fx-props-base: 280px; \}/)
  assert.match(pro, /:root\[data-ui-le980\] \.flowx \.fx-main \{ --fx-lib-base: 172px; --fx-props-base: 240px; \}/)
  assert.match(pro, /:root\[data-ui-le1120\] \.flowx \.fx-top \.fx-btn-label \{ display: none; \}/)
})

test('Flow e2e injects no substitute CSS/zoom; production styles must load', () => {
  const e2e = read('test/flow-pro-e2e.mjs')
  // 只允许检查「未注入」，不允许创建 style/link 或写入替代 zoom 规则
  assert.doesNotMatch(e2e, /document\.createElement\(['"]style['"]\)/)
  assert.doesNotMatch(e2e, /document\.createElement\(['"]link['"]\)/)
  assert.doesNotMatch(e2e, /textContent = ['"]#flowx\{zoom/)
  assert.doesNotMatch(e2e, /appendChild\(st\)/)
  assert.match(e2e, /tempStyle === false && z120\.flowProLoaded === true/)
  assert.match(pro, /--ui-vw\) \* 0\.4\)/)
  assert.doesNotMatch(pro, /40vw/)
})

test('Stage chrome avoidance: minimap stacks above tools when stage is narrow; tools stay on top', () => {
  assert.match(flow, /function layoutStageChrome\(\)/)
  assert.match(flow, /const stacked = gap \+ tw \+ gap \+ mw \+ gap > sw/)
  assert.match(flow, /stage\.style\.setProperty\('--fx-tools-h', tools\.offsetHeight \+ 'px'\)/)
  assert.match(flow, /stage\.classList\.toggle\('fx-chrome-stacked', stacked\)/)
  assert.match(flow, /renderViewTools\(\)\s*layoutStageChrome\(\)\s*renderMinimap\(\)/)
  assert.match(pro, /\.flowx \.fx-tools \{ z-index: 4; max-width: calc\(100% - 20px\); flex-wrap: wrap; \}/)
  assert.match(pro, /\.flowx \.fx-stage\.fx-chrome-stacked \.fx-minimap \{ bottom: calc\(10px \+ var\(--fx-tools-h, 36px\) \+ 10px\); \}/)
})

test('No hardcoded workspace paths in Flow front-end or its tests', () => {
  const files = ['public/flow-ui.js', 'public/flow-pro.css', 'test/flow-pro-e2e.mjs', 'test/flow-pro-ui.mjs']
  for (const f of files) {
    const src = read(f)
    assert.doesNotMatch(src, /\/workspace\//, f + ' 不应硬编码 /workspace 路径')
    assert.doesNotMatch(src, /\/home\/[A-Za-z0-9_.-]+/, f + ' 不应硬编码用户主目录')
  }
})
