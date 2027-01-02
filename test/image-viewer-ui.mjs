// Image Viewer 静态契约测试：image-viewer.js / image-viewer.css / preview-ui.js / views.js 的图片闭环约束。
// 真实浏览器行为验收见 test/image-viewer-e2e.mjs（无头 Chrome + 隔离 Host + 端口 4720–4729）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (file) => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const iv = read('public/image-viewer.js')
const css = read('public/image-viewer.css')
const preview = read('public/preview-ui.js')
const views = read('public/views.js')
const index = read('public/index.html')

test('统一图片查看器由 index.html 加载，且复用现有右栏预览（不新建弹窗）', () => {
  assert.match(index, /<link rel="stylesheet" href="\/image-viewer\.css" \/>/)
  assert.match(index, /<script src="\/image-viewer\.js"><\/script>/)
  assert.match(iv, /window\.PreviewWorkspace\.open\(data\)/)
  assert.match(iv, /window\.ImageViewer = \{ open, close, release, resolve, normalize, renderHtml, bind, unbind, track, descriptorOf, getState, inlineHtml, download, isBitmapMime \}/)
  // 不新建第二套 dialog/弹窗
  assert.doesNotMatch(iv, /createElement\(['"]dialog['"]\)|showModal\(/)
})

test('仅受支持位图；SVG/HTML/远程 URL/file URL 明确拒绝', () => {
  assert.match(iv, /const BITMAP = \/\^image\\\/\(png\|jpeg\|jpg\|gif\|webp\|bmp\)\$\/i/)
  assert.match(iv, /SVG 仅走文本安全预览/)
  assert.match(iv, /不接受远程 URL 或 file 地址/)
  assert.match(iv, /仅支持位图预览（PNG \/ JPEG \/ GIF \/ WebP \/ BMP）/)
  // 只走既有受控读取入口
  assert.match(iv, /api\('preview_file', \{ relativePath: d\.path \}, owner\)/)
  assert.match(iv, /api\('resource_read', \{ id: d\.id, maxBytes: MAX_FETCH_BYTES \}, owner\)/)
  assert.match(iv, /api\('attachment_read', \{ id: d\.id, maxBytes: MAX_FETCH_BYTES \}, owner\)/)
  assert.match(iv, /api\('download_file', \{ relativePath: d\.path \}, owner\)/)
  // 不直接 fetch/加载远程 URL
  assert.doesNotMatch(iv, /fetch\(['"]https?:/)
})

test('缩放/平移/适配/1:1/键盘复位/多图切换', () => {
  assert.match(iv, /data-iv-action="zoom-in"/)
  assert.match(iv, /data-iv-action="zoom-out"/)
  assert.match(iv, /data-iv-action="fit"/)
  assert.match(iv, /data-iv-action="actual"/)
  assert.match(iv, /data-iv-action="reset"/)
  assert.match(iv, /data-iv-action="prev"/)
  assert.match(iv, /data-iv-action="next"/)
  assert.match(iv, /data-iv-action="index"/)
  assert.match(iv, /const applyFit = \(\) =>/)
  assert.match(iv, /const applyActual = \(\) =>/)
  assert.match(iv, /const zoomAt = \(factor, cx, cy\) =>/)
  assert.match(iv, /viewport\.addEventListener\('pointerdown', onDown\)/)
  assert.match(iv, /viewport\.addEventListener\('wheel', onWheel, \{ passive: false \}\)/)
  // 键盘：+/- 缩放、0/r 复位、1 1:1、←/→ 切图、Home/End
  assert.match(iv, /k === '\+' \|\| k === '='/)
  assert.match(iv, /k === '0' \|\| k === 'r' \|\| k === 'R'/)
  assert.match(iv, /k === '1'/)
  assert.match(iv, /k === 'ArrowLeft' \|\| k === '\[/)
  assert.match(iv, /k === 'ArrowRight' \|\| k === '\]'/)
  assert.match(iv, /k === 'Home'/)
  assert.match(iv, /k === 'End'/)
  // 会话切换：异步结果丢弃 + OWNER_CHANGED
  assert.match(iv, /code: 'OWNER_CHANGED'/)
  assert.match(iv, /if \(st\.ownerSessionId && typeof id !== 'undefined' && id !== st\.ownerSessionId\) return/)
})

test('preview-ui 图片模式：统一渲染、工具栏图片动作、复用右栏展开', () => {
  assert.match(preview, /const imageMode = \(\) =>/)
  assert.match(preview, /window\.ImageViewer\.renderHtml\(current\)/)
  assert.match(preview, /window\.ImageViewer\?\.bind\?\.\(root, current, \{ onRefresh: refresh \}\)/)
  assert.match(preview, /data-pv-action="\$\{imgMode \? 'copy-image' : 'copy'\}"/)
  assert.match(preview, /if \(typeof window\.ImageActions\?\.addToInput !== 'function'\) return toast\('添加图片失败：图片操作组件未加载'\)/)
  assert.match(preview, /if \(typeof window\.ImageActions\?\.copyImage !== 'function'\) return toast\('复制图片失败：图片操作组件未加载'\)/)
  assert.match(preview, /window\.ImageViewer\.download\(window\.ImageViewer\.descriptorOf\?\.\(current\) \|\| current, \{ ownerSessionId: current\?\.ownerSessionId \|\| openOwner \}\)/)
  // 唯一契约：只调 addToInput/copyImage 并传 { owner }，不保留旧名回退与图片平行兜底
  assert.doesNotMatch(preview, /ImageActions\?\.(attach|copy)\b/)
  assert.match(preview, /window\.ImageActions\.copyImage\(d, \{ owner \}\)/)
  assert.match(preview, /window\.ImageActions\.addToInput\(d, \{ owner \}\)/)
  // 图片模式仍走 wyrmShowPreview（右栏展开 terminalMax 由 app.js 负责）
  assert.match(preview, /if \(typeof window\.wyrmShowPreview === 'function'\) window\.wyrmShowPreview\(current\)/)
  // 不新增第二个弹窗
  assert.doesNotMatch(preview, /showModal\(/)
})

test('views.js 位图产物与图片预览统一渲染；SVG 保持既有安全路径', () => {
  assert.match(views, /window\.ImageViewer\.inlineHtml\(\{/)
  assert.match(views, /window\.ImageViewer\.isBitmapMime\?\.\(mime\)/)
  assert.match(views, /<img class="media" alt="' \+ esc\(artifactName\(a\)\)/)
})

test('样式只用现有 token（深浅主题）、不重复 zoom、窄宽用 data-ui-le 断点', () => {
  assert.match(css, /\.iv-viewport \{/)
  assert.match(css, /var\(--surface\)/)
  assert.match(css, /var\(--rule\)/)
  assert.match(css, /var\(--accent\)/)
  assert.doesNotMatch(css, /zoom:/)
  assert.doesNotMatch(css, /@media \(max-width|@media \(min-width/)
  assert.match(css, /:root\[data-ui-le1120\] \.iv-bar/)
})

test('测试不注入替代样式；无硬编码工作区路径', () => {
  const e2e = read('test/image-viewer-e2e.mjs')
  assert.doesNotMatch(e2e, /document\.createElement\(['"]style['"]\)/)
  assert.doesNotMatch(e2e, /document\.createElement\(['"]link['"]\)/)
  for (const f of ['public/image-viewer.js', 'public/image-viewer.css', 'public/preview-ui.js', 'public/views.js', 'test/image-viewer-e2e.mjs']) {
    const src = read(f)
    assert.doesNotMatch(src, /\/workspace\//, f + ' 不应硬编码 /workspace 路径')
    assert.doesNotMatch(src, /\/home\/[A-Za-z0-9_.-]+/, f + ' 不应硬编码用户主目录')
  }
})
