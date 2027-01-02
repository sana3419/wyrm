// v1.0 第一波 · B：审阅/检查点前端独立模块（ReviewUI）静态 + 纯渲染断言（无浏览器/无入口接线）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const src = fs.readFileSync(new URL('../public/review-ui.js', import.meta.url), 'utf8')
const css = fs.readFileSync(new URL('../public/review-ui.css', import.meta.url), 'utf8')
const sandbox = { window: {}, console, Number, Date, Map, Array, String, JSON, Promise }
sandbox.window = sandbox
vm.runInNewContext(src, sandbox)
const R = sandbox.ReviewUI
const session = {
  id: 's1',
  messages: [
    {
      id: 'm1', role: 'user', turnId: 't1',
      turnChanges: {
        version: 1, status: 'complete', complete: true, turnId: 't1',
        files: [
          { path: 'src/a.js', status: 'modified', stats: 'exact', added: 1, removed: 1, diff: [[' ', 'const x = 1'], ['-', 'const y = 2'], ['+', 'const y = 3'], [' ', 'export {}']] },
          { path: 'img.png', status: 'modified', stats: 'binary', added: null, removed: null, issue: '二进制文件，无法按行统计' },
        ],
      },
    },
    { id: 'm2', role: 'assistant', text: 'ok' },
  ],
}

test('本轮审阅：默认行内，切并排后由同一净差异生成左右两列；未知项如实显示不伪造差异', () => {
  R.state.mode = 'inline'; R.state.file = ''
  const inline = R.renderTurnReview(session, 0, 1)
  assert.match(inline, /本轮文件审阅 · 2 个文件/)
  assert.match(inline, /data-rv-mode="inline"[^>]*aria-pressed="true"/)
  assert.match(inline, /class="rv-diff rv-inline"/)
  assert.match(inline, /<div class="rv-line rv-del">/)
  assert.match(inline, /<div class="rv-line rv-add">/)
  assert.match(inline, /data-rv-file="img\.png"/)
  assert.doesNotMatch(inline, /rv-scope/) // 说明只在检查点区域出现一次
  R.state.mode = 'split'
  const split = R.renderTurnReview(session, 0, 1)
  assert.match(split, /class="rv-split2"/)
  assert.match(split, /修改前<small>行号为差异片段序号<\/small>/)
  assert.match(split, /修改后<small>行号为差异片段序号<\/small>/)
  assert.match(split, /rv-sline rv-del"><span class="rv-ln">2<\/span><span class="rv-sign">−<\/span><pre class="rv-text">const y = 2/)
  assert.match(split, /rv-sline rv-add"><span class="rv-ln">2<\/span><span class="rv-sign">\+<\/span><pre class="rv-text">const y = 3/)
  assert.doesNotMatch(split, /rv-cell/) // 不再每行一个滚动容器
  assert.match(split, /data-rv-mode="split"[^>]*aria-pressed="true"/)
  // 增删不等：纯新增/纯删除的对侧为中性占位（rv-ph），不把 +3/-0 画成三行删除
  const uneven = { messages: [{ id: 'u', role: 'user', turnChanges: { version: 1, status: 'complete', complete: true, files: [{ path: 'x.js', status: 'modified', stats: 'exact', added: 3, removed: 1, diff: [['-', 'oldLine'], ['+', 'newA'], ['+', 'newB'], ['+', 'newC']] }] } }] }
  const unevenHtml = R.renderTurnReview(uneven, 0, 0)
  assert.equal((unevenHtml.match(/rv-sline rv-del/g) || []).length, 1)
  assert.equal((unevenHtml.match(/rv-sline rv-add/g) || []).length, 3)
  assert.equal((unevenHtml.match(/rv-sline rv-ph/g) || []).length, 2) // 左列 2 个（对应纯新增，中性占位）
  R.state.file = ''
  R.state.file = 'img.png'
  const binary = R.renderTurnReview(session, 0, 1)
  assert.match(binary, /二进制文件，无法按行统计/)
  assert.doesNotMatch(binary, /class="rv-diff/)
  R.state.mode = 'inline'; R.state.file = ''
})

test('本轮审阅：无记录/非 turnChanges 输入不渲染；净零/截断/部分统计如实说明', () => {
  assert.equal(R.renderTurnReview({ messages: [{ id: 'x', role: 'user' }] }, 0, 0), '')
  assert.equal(R.renderTurnReview(session, 1, 1), '')
  const netZero = { messages: [{ id: 'm', role: 'user', turnChanges: { version: 1, status: 'complete', complete: true, files: [{ path: 'a', status: 'net-zero', netZero: true, stats: 'exact', added: 0, removed: 0 }] } }] }
  assert.match(R.renderTurnReview(netZero, 0, 0), /本轮没有有记录的净文件变更/)
  const partial = { messages: [{ id: 'm', role: 'user', turnChanges: { version: 1, status: 'partial', complete: false, files: [{ path: 'a', status: 'modified', stats: 'exact', added: 1, removed: 0, diffTruncated: true, diff: [['+', 'x']] }] } }] }
  const html = R.renderTurnReview(partial, 0, 0)
  assert.match(html, /仅统计有记录的变更，部分项未统计/)
  assert.match(html, /差异过长已截断/)
})

test('检查点面板：列出名称/轮次/覆盖范围；后端不可用时不显示可用动作并明确提示', () => {
  const list = [{ id: 'cp-1', name: '初始版本', turnKey: 'turn-1', messageId: 'm1', createdAt: 1700000000000, coverage: { fileCount: 2, files: [{ path: 'a.txt' }, { path: 'b.txt' }], scopeNote: R.SCOPE_NOTE } }]
  const html = R.renderCheckpoints(session, list)
  assert.match(html, /初始版本/)
  assert.match(html, /轮次 turn-1 · 覆盖 2 个文件/)
  assert.match(html, /a\.txt、b\.txt/)
  assert.match(html, /data-rv-cp="preview" data-rv-id="cp-1"/)
  assert.match(html, /保存为检查点/)
  const off = R.renderCheckpoints(session, [], { unavailable: '未知操作' })
  assert.match(off, /检查点功能暂不可用：未知操作/)
  assert.match(off, /data-rv-cpname disabled/)
  assert.doesNotMatch(off, /data-rv-cp="preview"/)
})

test('恢复预览：可恢复才出现确认按钮；冲突/不可恢复时禁止确认并明确原因（无 overwrite 入口）', () => {
  const okPv = { checkpoint: { id: 'cp-1', name: '初始版本', turnKey: 'turn-1' }, token: 'tk', canRestore: true, conflicts: [], reason: '', files: [{ path: 'a.txt', action: 'replace', conflict: false }, { path: 'b.txt', action: 'delete', conflict: false }] }
  const okHtml = R.previewHtml(okPv)
  assert.match(okHtml, /data-rv-cp="restore" data-rv-id="cp-1" data-rv-token="tk"/)
  assert.match(okHtml, /恢复为命名时版本/)
  assert.match(okHtml, /删除（命名后新增）/)
  const badPv = { checkpoint: { id: 'cp-1', name: '初始版本' }, token: 'tk', canRestore: false, conflicts: ['a.txt'], reason: '磁盘文件已被外部修改，已阻止覆盖：a.txt', files: [{ path: 'a.txt', action: 'replace', conflict: true }] }
  const badHtml = R.previewHtml(badPv)
  assert.doesNotMatch(badHtml, /data-rv-cp="restore"/)
  assert.match(badHtml, /磁盘已变化，禁止覆盖/)
  assert.equal((badHtml.match(/已阻止覆盖/g) || []).length, 1) // 冲突说明只出现一次
  assert.match(badHtml, /rv-pf conflict/)
  // 命名轮记录的文件被外部修改（后端 action:'blocked'）：同样禁止确认并说明无法回到命名时版本
  const blockedPv = { checkpoint: { id: 'cp-1', name: '初始版本' }, token: 'tk', canRestore: false, conflicts: ['a.txt'], reason: '磁盘文件已被外部修改，已阻止覆盖：a.txt', files: [{ path: 'a.txt', action: 'blocked', conflict: true }] }
  const blockedHtml = R.previewHtml(blockedPv)
  assert.doesNotMatch(blockedHtml, /data-rv-cp="restore"/)
  assert.match(blockedHtml, /外部修改，无法回到命名时版本/)
  assert.match(R.SCOPE_NOTE, /命名轮完成时的版本/)
  const cpOnly = R.renderCheckpoints(session, [{ id: 'cp-1', name: 'x', turnKey: 't', messageId: 'm1', createdAt: 0, coverage: { fileCount: 0, files: [] } }])
  assert.match(cpOnly, /<details class="rv-cp-fold" open>/)
  assert.equal((cpOnly.match(/rv-scope/g) || []).length, 1)
  assert.equal((cpOnly.match(/命名轮完成时的版本/g) || []).length, 2) // summary 一次 + 范围说明一次
  assert.match(cpOnly, /仅恢复文件、不改对话/)
})

test('模块契约：只调 checkpoint_* 动作、恢复不带 overwrite、不声称可恢复任意 Git/shell 改动', () => {
  for (const action of ['checkpoint_list', 'checkpoint_create', 'checkpoint_rename', 'checkpoint_delete', 'checkpoint_preview', 'checkpoint_restore']) assert.match(src, new RegExp("'" + action + "'"))
  assert.match(src, /checkpoint_restore', \{ id: session\.id, checkpointId: cpId, token: btn\.dataset\.rvToken \|\| '' \}/)
  assert.doesNotMatch(src, /overwrite/)
  assert.doesNotMatch(src, /git (checkout|reset|restore)/i)
  assert.match(src, /已阻止覆盖/)
  assert.match(css, /\.rv-split2 \{ display: grid; grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/)
  assert.match(css, /\.rv-col-body \{ overflow: auto;/)
  assert.doesNotMatch(css, /\.rv-cell/) // 横向滚动在整列（每侧至多一条），不是每行
  assert.match(src, /data-rv-col-body/)
  assert.match(src, /other\.scrollTop = col\.scrollTop/) // 垂直滚动同步
  assert.match(css, /data-ui-le760/)
  assert.doesNotMatch(css, /zoom:/)
})
