import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const context = {
  window: {}, document: { addEventListener() {} },
  fileIcon: () => 'file', icon: () => '<svg></svg>',
  esc: text => String(text).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;'),
}
vm.runInNewContext(fs.readFileSync(new URL('../public/turn-changes.js', import.meta.url), 'utf8'), context)
const render = context.window.TurnChanges.render
const file = (path, added = 1, removed = 2) => ({ path, stats: 'exact', status: 'modified', added, removed, diff: [['+', 'test']] })
const record = (files, status = 'complete') => ({ version: 1, turnId: 't1', status, complete: status === 'complete', files })
const session = { id: 'owner', messages: [{ role: 'user', turnId: 't1' }, { role: 'assistant', text: 'done' }] }
const html = data => {
  session.messages[0].turnChanges = data
  return render(session, 0, 1)
}
assert.equal(html(undefined), '')
assert.equal(html(record([], 'none')), '')
const reverted = html(record([{ ...file('zero.js'), netZero: true, status: 'net-zero' }]))
assert.match(reverted, /本轮修改已还原（净零）/)
assert.doesNotMatch(reverted, /0 个文件|[+−]0/)
const unknown = html(record([{ path: 'large.bin', stats: 'too-large', status: 'added' }], 'unknown'))
assert.match(unknown, /large.bin/)
assert.match(unknown, /未统计/)
assert.doesNotMatch(unknown, /个文件|[+−]\d/)

assert.equal(html({ ...record([file('wrong')]), turnId: 't2' }), '')
assert.doesNotMatch(html(record([], 'unknown')), /[+−]\d|0 个文件/)
const partial = html(record([file('a'), { path: 'raw.bin', stats: 'binary', status: 'added', added: null, removed: null }], 'partial'))
assert.match(partial, /已统计 1 个文件/)
assert.match(partial, /仅统计有记录的变更/)
assert.match(partial, /二进制文件/)
assert.doesNotMatch(partial, /[+−]0/)
const many = html(record([
  file('web/lib/index.js', 99), file('api/lib/index.js'), file('tools/config.js'),
  file('web/lib/index.js', 1233), file('中文/<button>".txt'),
]))
assert.match(many, /修改了 4 个文件/)
assert.match(many, /\+1,236/)
assert.match(many, /−8/)
assert.match(many, /再显示 1 个文件/)
assert.equal(many.split('<details')[0].match(/data-tc-path/g).length, 3)
assert.match(many, />web\/lib\/index.js</)
assert.match(many, />api\/lib\/index.js</)
assert.match(many, />config.js</)
assert.ok(!many.includes('<button>".txt'))
assert.equal(render(session, 1, 1), '')
console.log('turn-changes: history boundaries, net zero, partial stats, duplicate paths, labels and escaping passed')

const legacy = { id: 'old', messages: [{ role: 'user' }, { role: 'diff' }, { role: 'assistant', tools: [] }, { role: 'user', steering: true }, { role: 'assistant' }] }
assert.equal(render(legacy, 0, 4), '')
legacy.messages[0].turnChanges = record([file('old.js')])
assert.equal((render(legacy, 0, 4).match(/class="turn-changes"/g) || []).length, 1)
for (let i = 1; i < 5; i++) assert.equal(render(legacy, i, 4), '')
