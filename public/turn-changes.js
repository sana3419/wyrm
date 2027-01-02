// Render only the immutable per-turn record. Never query the working tree for history.
;(() => {
  const expanded = new Set()
  document.addEventListener('toggle', event => {
    const details = event.target
    if (!details.matches?.('.turn-changes > details')) return
    const key = details.parentElement.dataset.tcKey
    expanded.delete(key)
    if (details.open) expanded.add(key)
    if (expanded.size > 200) expanded.delete(expanded.values().next().value)
  }, true)
  const format = new Intl.NumberFormat('en-US')
  const kinds = { added: ['A', '新增'], modified: ['M', '修改'], deleted: ['D', '删除'] }
  const unavailable = { binary: '二进制文件', 'too-large': '超过统计上限', unknown: '统计不可用' }
  const keyFor = (session, first, start) => encodeURIComponent(JSON.stringify([session.id, first.turnId || first.id || start]))
  const count = n => Number.isSafeInteger(n) && n >= 0
  const exact = f => f.stats === 'exact' && count(f.added) && count(f.removed)
  const numbers = f => `<span class="tc-count"><span class="tc-plus">+${format.format(f.added)}</span><span class="tc-minus">−${format.format(f.removed)}</span></span>`

  // Use the shortest unique trailing path, including the root-file case (x vs src/x).
  function labels(files) {
    const counts = new Map()
    const paths = files.map(({ path }) => {
      const parts = path.split('/')
      const suffixes = []
      for (let i = parts.length - 1; i >= 0; i--) {
        const suffix = parts.slice(i).join('/')
        counts.set(suffix, (counts.get(suffix) || 0) + 1)
        suffixes.push(suffix)
      }
      return suffixes
    })
    return paths.map((values, i) => values.find(name => counts.get(name) === 1) || files[i].path)
  }

  function render(session, start, end) {
    const messages = session?.messages
    const first = messages?.[start]
    if (!Number.isInteger(start) || start < 0 || !first || first.role !== 'user' || first.steering || !Number.isInteger(end) || end < start || end >= messages.length) return ''
    const record = first.turnChanges
    if (!record || record.version !== 1 || !['complete', 'partial', 'unknown'].includes(record.status) || (first.turnId && record.turnId !== first.turnId)) return ''
    const unknown = '<div class="turn-changes tc-note">本轮有文件变更，但无法统计净行数</div>'
    if (!Array.isArray(record.files)) return ''
    const byPath = new Map()
    for (const f of record.files) if (f?.path) byPath.set(f.path, f)
    const files = [...byPath.values()].filter(f => !f.netZero && f.status !== 'net-zero')
    if (!files.length) {
      if (!record.complete) return unknown
      return byPath.size ? '<div class="turn-changes tc-note">本轮修改已还原（净零）</div>' : ''
    }
    const known = record.status === 'unknown' ? [] : files.filter(exact)
    const total = known.reduce((n, f) => ({ added: n.added + f.added, removed: n.removed + f.removed }), { added: 0, removed: 0 })
    const partial = record.status !== 'complete' || !record.complete || known.length !== files.length
    const names = labels(files)
    const key = keyFor(session, first, start)
    const rows = files.map((f, i) => {
      const kind = Object.hasOwn(kinds, f.status) ? kinds[f.status] : ['?', '状态未知']
      const measured = record.status !== 'unknown' && exact(f)
      const stats = measured ? numbers(f) : `<span class="tc-note" title="${esc(unavailable[f.stats] || '统计不可用')}">未统计</span>`
      return `<button type="button" class="tc-file" data-tc-path="${esc(f.path)}" title="${esc(f.path)}" aria-haspopup="dialog">` +
        icon(fileIcon(f.path)) + `<span class="tc-name">${esc(names[i])}</span>` +
        `<span class="tc-kind" aria-label="${kind[1]}" title="${kind[1]}">${kind[0]}</span>` +
        (measured && !f.diff?.length ? '<span class="tc-note">无差异详情</span>' : '') + stats + '</button>'
    })
    const more = rows.length - 3
    return `<section class="turn-changes" data-tc-start="${start}" data-tc-key="${key}" aria-label="本轮文件变更，仅统计有记录的变更">` +
      (known.length ? `<div class="tc-head" title="仅统计有记录的变更，不含其他工作区改动"><strong>${partial ? '已统计' : '修改了'} ${format.format(known.length)} 个文件</strong>${numbers(total)}</div>`
        : '<div class="tc-head">本轮有文件变更，但无法统计净行数</div>') +
      (partial && known.length ? '<div class="tc-note tc-scope">仅统计有记录的变更，行数不含未知项</div>' : '') +
      rows.slice(0, 3).join('') + (more > 0 ? `<details${expanded.has(key) ? ' open' : ''} data-detail="tc-${key}"><summary>${icon('chevron-down')}<span>再显示 ${format.format(more)} 个文件</span><span>收起</span></summary>${rows.slice(3).join('')}</details>` : '') + '</section>'
  }

  document.addEventListener('click', event => {
    const button = event.target.closest?.('.turn-changes [data-tc-path]')
    if (!button) return
    const { tcStart, tcKey } = button.closest('[data-tc-key]').dataset
    const first = s?.messages[Number(tcStart)]
    if (!first || tcKey !== keyFor(s, first, Number(tcStart))) return
    const f = first.turnChanges?.files.findLast(item => item.path === button.dataset.tcPath)
    if (!f || f.netZero) return
    if (!exact(f) || !f.diff?.length) {
      show(f.path, `<p>${esc(f.issue || unavailable[f.stats] || '本轮没有可用的差异详情')}</p>`)
      return
    }
    const note = f.diffTruncated ? '本轮净差异 · 内容已截断' : '本轮净差异'
    show(f.path, `<div class="tc-dialog"><span>${note}</span><button type="button" class="outline tiny">复制修改后片段</button></div>` + diff({ file: f.path, lines: f.diff }, null))
    if (f.diffTruncated) {
      // The shared renderer counts the displayed hunk; this header describes the whole turn.
      const plus = modal.querySelector('.diffhead .ok.change')
      const minus = modal.querySelector('.diffhead .error.change')
      if (plus) plus.textContent = '+' + format.format(f.added)
      if (minus) minus.textContent = '−' + format.format(f.removed)
    }
    modal.querySelector('.tc-dialog button').onclick = async () => {
      const text = f.diff.filter(([sign]) => sign === '+' || sign === ' ').map(([, line]) => line).join('\n')
      try { await navigator.clipboard.writeText(text); toast('已复制') } catch { toast('复制失败，请手动选择文本') }
    }
  })
  window.TurnChanges = { render }
})()
