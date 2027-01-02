import { register } from 'node:module'
register('./hooks.mjs', import.meta.url)
const ROOT = new URL('..', import.meta.url).href
const fs = await import('node:fs')
const os = await import('node:os')
const path = await import('node:path')
const net = await import('node:net')
const vm = await import('node:vm')

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-preview-'))
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wyrm-preview-proj-'))
const port = await new Promise((resolve, reject) => {
  const server = net.createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => { const p = server.address().port; server.close(() => resolve(p)) })
})
process.env.WYRM_HOME = home; process.env.PORT = String(port); process.env.WYRM_DEMO = '0'
let pass = 0, fail = 0
const ok = (name, condition, detail = '') => { if (condition) { pass++; console.log('  ✓', name) } else { fail++; console.log('  ✗', name, detail) } }
const api = async (action, params = {}) => {
  const r = await fetch('http://127.0.0.1:' + port + '/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...params }) })
  const j = await r.json(); if (!r.ok) throw new Error(j.payload?.error || j.error); return j.payload
}

await import(ROOT + 'packages/coding-agent/src/core/workbench/http.mjs')
await new Promise((r) => setTimeout(r, 900))
try {
  const created = await api('create_and_prompt', { text: '/scan', cwd: proj, environmentId: 'local', model: '' })
  await new Promise((r) => setTimeout(r, 400))
  fs.writeFileSync(path.join(proj, 'preview.md'), '# Preview\n\n- markdown\n')
  fs.writeFileSync(path.join(proj, 'preview.csv'), 'name,value\na,1\nb,2\n')
  fs.writeFileSync(path.join(proj, 'preview.html'), '<h1>Hello</h1><script>window.bad=1</script>')
  fs.writeFileSync(path.join(proj, 'preview.js'), 'const answer = 42\n')
  const largeText = Buffer.alloc(3 * 1024 * 1024, 65)
  fs.writeFileSync(path.join(proj, 'large.txt'), largeText)
  fs.writeFileSync(path.join(proj, 'preview.bin'), Buffer.from([0, 1, 2, 3]))
  const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'
  fs.writeFileSync(path.join(proj, 'preview.pdf'), pdf)
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454eae426082', 'hex')
  fs.writeFileSync(path.join(proj, 'preview.png'), png)

  const md = await api('preview_file', { id: created.id, relativePath: 'preview.md' })
  ok('Markdown 返回文本内容', !md.binary && md.content.includes('# Preview'))
  const csv = await api('preview_file', { id: created.id, relativePath: 'preview.csv' })
  ok('CSV 返回文本内容', !csv.binary && csv.content.includes('name,value'))
  const html = await api('preview_file', { id: created.id, relativePath: 'preview.html' })
  ok('HTML 返回文本内容', !html.binary && html.content.includes('<h1>Hello</h1>'))
  const code = await api('preview_file', { id: created.id, relativePath: 'preview.js' })
  ok('代码返回文本内容', !code.binary && code.content.includes('const answer'))
  const largePreview = await api('preview_file', { id: created.id, relativePath: 'large.txt' })
  const largeDownload = await api('download_file', { id: created.id, relativePath: 'large.txt' })
  ok('大文本预览明确截断', largePreview.truncated && Buffer.byteLength(largePreview.content) === 2 * 1024 * 1024)
  ok('大文本下载保持 3 MiB 完整内容', Buffer.from(largeDownload.data, 'base64').length === largeText.length)
  const pdfPreview = await api('preview_file', { id: created.id, relativePath: 'preview.pdf' })
  ok('PDF 返回受限 data URI', pdfPreview.binary && pdfPreview.previewData?.startsWith('data:application/pdf;base64,'))
  const image = await api('preview_file', { id: created.id, relativePath: 'preview.png' })
  ok('图片返回 data URI', image.binary && image.image?.startsWith('data:image/png;base64,'))
  const binary = await api('preview_file', { id: created.id, relativePath: 'preview.bin' })
  ok('二进制文件保持下载提示', binary.binary && !binary.previewData)
} catch (error) {
  fail++; console.log('  ✗ 异常:', error.stack || error.message)
}

// 前端纯渲染函数：用 vm 加载真实 views.js，rich 由现有 app.js 提供，这里用安全桩验证结构。
try {
  const ctx = {
    console,
    window: {},
    esc: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]),
    rich: (text) => '<p>' + String(text).replace(/[<>&]/g, '') + '</p>',
  }
  vm.createContext(ctx)
  const source = fs.readFileSync(new URL('../public/views.js', import.meta.url), 'utf8')
  vm.runInContext(source + '\n;globalThis.__preview = { textPreview, csvTable, htmlPreview, pdfPreview }', ctx)
  const { textPreview, csvTable, htmlPreview, pdfPreview } = ctx.__preview
  ok('Markdown 走安全富文本渲染', textPreview('# Title', 'text/markdown', 'a.md').includes('<p># Title</p>'), textPreview('# Title', 'text/markdown', 'a.md'))
  ok('CSV 渲染表格并转义', csvTable('a,b\n<1>,2').includes('<table') && csvTable('a,b\n<1>,2').includes('&lt;1&gt;'))
  ok('HTML 使用 sandbox 与 CSP', htmlPreview('<script>x</script><h1>H</h1>').includes('sandbox=""') && htmlPreview('<script>x</script>').includes('Content-Security-Policy'))
  ok('PDF 使用内嵌 iframe', pdfPreview('data:application/pdf;base64,AAA').includes('file-pdf'))
  ok('代码预览带高亮容器', textPreview('const x = 1', 'text/plain', 'a.js').includes('code-preview'))
} catch (error) {
  fail++; console.log('  ✗ 前端渲染异常:', error.stack || error.message)
}

fs.rmSync(home, { recursive: true, force: true })
fs.rmSync(proj, { recursive: true, force: true })
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
