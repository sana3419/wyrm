// Open keys are matched by type, MIME and finally MIME family. Renderers return
// trusted markup, so text fields must pass through esc() or rich().
const artifactViews = new Map()
function registerArtifactView(key, renderer) {
  artifactViews.set(key.toLowerCase(), renderer)
}
function mimeKey(value) {
  return String(value || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase()
}
function artifactMime(a) {
  return (
    [a.mimeType, a.type].map(mimeKey).find((k) => /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(k)) ||
    (typeof a.content === 'string' ? 'text/plain' : 'application/json')
  )
}
function artifactText(a) {
  const v = a.content ?? a.uri ?? ''
  return typeof v === 'string' ? v : JSON.stringify(v, null, 2)
}
function artifactBytes(a) {
  if (typeof a.content === 'string' && a.meta?.encoding === 'base64') {
    const raw = atob(a.content.replace(/\s+/g, ''))
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    return bytes
  }
  return artifactText(a)
}
function artifactBlob(a) {
  return new Blob([artifactBytes(a)], { type: artifactMime(a) })
}
function artifactName(a) {
  if (a.meta?.name) return a.meta.name
  const suffix = artifactMime(a).split('/')[1]
  const ext =
    { __proto__: null, plain: 'txt', markdown: 'md', jpeg: 'jpg', 'octet-stream': 'bin' }[suffix] || suffix
  return 'artifact.' + ext.replace(/[^a-z0-9_+-]/g, '')
}
function plainArtifact(a) {
  return '<pre class="output">' + esc(artifactText(a)) + '</pre>'
}
function csvTable(text) {
  const rows = []
  let row = [], cell = '', quoted = false
  const input = String(text || '').slice(0, 500000)
  for (let i = 0; i < input.length && rows.length < 201; i++) {
    const ch = input[i]
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
    else if (ch !== '\r') cell += ch
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  if (!rows.length) return '<p class="hint">空表格</p>'
  const cols = Math.min(50, Math.max(...rows.map((r) => r.length)))
  const head = rows[0].slice(0, cols).map((v) => '<th>' + esc(v) + '</th>').join('')
  const body = rows.slice(1, 201).map((r) => '<tr>' + r.slice(0, cols).map((v) => '<td>' + esc(v) + '</td>').join('') + '</tr>').join('')
  return '<div class="file-table-wrap"><table class="file-table"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>'
}
function htmlPreview(content) {
  const doc = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:"></head><body>' + String(content || '') + '</body></html>'
  return '<iframe class="file-html" sandbox="" srcdoc="' + esc(doc) + '"></iframe>'
}
function pdfPreview(dataUri) {
  return '<iframe class="file-pdf" src="' + esc(dataUri) + '"></iframe>'
}
function mediaPreview(dataUri, mime) {
  return mime.startsWith('audio/')
    ? '<audio class="file-media" controls src="' + esc(dataUri) + '"></audio>'
    : '<video class="file-media" controls src="' + esc(dataUri) + '"></video>'
}
function textPreview(content, mime, name) {
  const text = String(content ?? '')
  const ext = fileType(name || '')
  if (mime === 'text/markdown' || ext === 'md' || ext === 'markdown')
    return '<div class="md file-markdown">' + (typeof rich === 'function' ? rich(text) : esc(text)) + '</div>'
  if (mime === 'text/html' || ext === 'html' || ext === 'htm') return htmlPreview(text)
  if (mime === 'text/csv' || ext === 'csv' || ext === 'tsv') return csvTable(text)
  if (mime === 'application/json' || ext === 'json') {
    try { return '<pre class="output file-preview">' + esc(JSON.stringify(JSON.parse(text), null, 2)) + '</pre>' } catch {}
  }
  if (['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'go', 'rs', 'c', 'cpp', 'h', 'java', 'sql', 'sh', 'bash', 'json', 'yaml', 'yml', 'toml'].includes(ext))
    return '<pre class="output file-preview code-preview">' + text.split('\n').map((line) => syntax(line, ext)).join('\n') + '</pre>'
  return '<pre class="output file-preview">' + esc(text) + '</pre>'
}
registerArtifactView('text/markdown', (a) => '<div class="md">' + rich(artifactText(a)) + '</div>')
registerArtifactView('application/json', (a) => {
  const value = typeof a.content === 'string' ? JSON.parse(a.content) : a.content
  return '<pre class="output">' + esc(JSON.stringify(value, null, 2)) + '</pre>'
})
registerArtifactView('text/*', plainArtifact)
registerArtifactView('text/plain', (a) => textPreview(artifactText(a), 'text/plain', a.meta?.name || artifactName(a)))
registerArtifactView('text/html', (a) => htmlPreview(artifactText(a)))
registerArtifactView('text/csv', (a) => csvTable(artifactText(a)))
registerArtifactView('application/pdf', (a) => a.content && a.meta?.encoding === 'base64'
  ? pdfPreview('data:application/pdf;base64,' + a.content)
  : '<p class="hint">PDF 产物请下载查看。</p>')
// Open research provenance: numbered source cards keyed to inline [n] citations.
function sourceCards(sources) {
  if (!Array.isArray(sources) || !sources.length) return '<p class="hint">没有来源记录</p>'
  return (
    '<div class="sources">' +
    sources
      .map((src, i) => {
        let domain = ''
        try {
          domain = new URL(src.url).hostname
        } catch {}
        const link = /^https?:\/\//i.test(String(src.url || '').trim())
        return (
          '<div class="source-card' +
          (src.verified === false ? ' doubtful' : '') +
          '"><span class="src-num">' +
          (i + 1) +
          '</span><div class="src-body"><div class="src-title">' +
          esc(src.title || domain || '来源 ' + (i + 1)) +
          '</div><div class="src-meta">' +
          esc(domain) +
          (src.verified === true
            ? '<span class="ok">已核验</span>'
            : src.verified === false
              ? '<span class="warn">存疑</span>'
              : '') +
          '</div>' +
          (src.snippet ? '<p class="src-snippet">' + esc(src.snippet) + '</p>' : '') +
          (link
            ? '<a class="src-url" href="' +
              esc(src.url) +
              '" target="_blank" rel="noreferrer">' +
              esc(src.url) +
              '</a>'
            : '') +
          '</div></div>'
        )
      })
      .join('') +
    '</div>'
  )
}
registerArtifactView('application/vnd.wyrm.sources+json', (a) => {
  const v = typeof a.content === 'string' ? JSON.parse(a.content) : a.content
  return sourceCards(Array.isArray(v) ? v : v?.sources)
})
registerArtifactView('application/vnd.wyrm.report+json', (a) => {
  const v = typeof a.content === 'string' ? JSON.parse(a.content) : a.content
  return '<div class="md">' + rich(v?.markdown || '') + '</div>' + sourceCards(v?.sources)
})
for (const [family, tag] of [
  ['image', 'img'],
  ['audio', 'audio'],
  ['video', 'video'],
]) {
  registerArtifactView(family + '/*', (a, mime) => {
    if (typeof a.content !== 'string' || a.meta?.encoding !== 'base64' || !/^[-a-z0-9+/.]+$/.test(mime))
      return plainArtifact(a)
    const src = 'data:' + mime + ';base64,' + a.content.replace(/\s+/g, '')
    // 位图产物：与右栏图片预览统一渲染（同一查看器/样式；点击在右栏打开，可缩放/平移/适配/1:1/多图切换）。
    // SVG 等非位图继续走既有安全渲染路径，不进入图片查看器。
    if (tag === 'img') {
      if (typeof window.ImageViewer?.inlineHtml === 'function' && window.ImageViewer.isBitmapMime?.(mime)) {
        const inline = window.ImageViewer.inlineHtml({
          source: 'artifact', artifact: a, id: a.id, mimeType: mime, name: artifactName(a),
          content: a.content, encoding: 'base64', size: a.size, alt: a.meta?.alt || artifactName(a),
        })
        if (inline) return inline
      }
      return '<img class="media" alt="' + esc(artifactName(a)) + '" src="' + esc(src) + '">'
    }
    return '<' + tag + ' class="media" controls preload="metadata" src="' + esc(src) + '"></' + tag + '>'
  })
}
// Rendered previews are memoized: full-state snapshots no longer re-run
// marked+DOMPurify over every historical report on every event.
const previewCache = new Map()
function artifactPreview(a) {
  const mime = artifactMime(a)
  const sig = JSON.stringify([a.id, mime, a.type, a.uri, a.meta, a.content])
  const hit = previewCache.get(sig)
  if (hit !== undefined) return hit
  let html
  if (a.content == null && a.uri) html = '<p class="hint">外部文件引用</p>' + plainArtifact(a)
  else {
    // Same priority as artifactMime: mimeType first, then type.
    const renderer =
      artifactViews.get(mime) ||
      artifactViews.get(mimeKey(a.type)) ||
      (mime.endsWith('+json') && artifactViews.get('application/json')) ||
      artifactViews.get(mime.split('/')[0] + '/*')
    try {
      if (renderer) html = renderer(a, mime)
      else if (a.meta?.encoding === 'base64') html = '<p class="hint">二进制产物，可下载查看</p>'
    } catch {}
  }
  html ??= plainArtifact(a)
  if (previewCache.size > 128) previewCache.delete(previewCache.keys().next().value)
  if (sig.length < 100000 && html.length < 250000) previewCache.set(sig, html)
  return html
}
function artifactCard(a, i) {
  const reference = a.content == null && a.uri
  const report = artifactMime(a) === 'application/vnd.wyrm.report+json'
  return (
    '<details open class="art"><summary>' +
    icon('file-text') +
    '<span class="grow">' +
    esc(a.meta?.name || a.type || artifactName(a)) +
    '</span><small>' +
    esc(artifactMime(a)) +
    '</small>' +
    (report ? ib('exportreport', 'file-down', '导出报告+来源合并 Markdown', i) : '') +
    (reference ? ib('copyuri', 'copy', '复制文件引用', i) : ib('download', 'download', '下载产物', i)) +
    (reference ? '' : ib('attachart', 'paperclip', '添加到对话（作为附件）', i)) +
    ib('artifactpreview', 'maximize-2', '打开预览工作区', i) +
    '</summary>' +
    artifactPreview(a) +
    '</details>'
  )
}

// Highlight individual diff lines without interpreting source text as HTML.
const wordSets = new Map()
function language(extensions, words, comment = '//') {
  const spec = { keywords: new Set(words.split(' ')), comment }
  for (const key of extensions.split(' ')) wordSets.set(key, spec)
}
language(
  'js jsx mjs cjs ts tsx mts cts vue svelte',
  'import export class default const let var if else return function async await new for of in while true false null undefined throw try catch finally this typeof extends interface type implements enum from as switch case break continue yield static public private readonly',
)
language(
  'py pyi',
  'import from def class lambda if elif else pass in is try except finally return yield for while True False None and or not with as async await raise global del',
  '#',
)
language(
  'rs go c cpp h hpp cs java kt swift',
  'fn let mut pub use self impl struct enum match mod return if else while for in static void type const var int bool true false string float double char long class interface new import include public private async await func package range defer nil err switch case break continue',
)
language(
  'sql',
  'select from where as update delete insert into values having group by order limit join on left right inner outer or and not null count distinct create table set drop alter',
  '--',
)
language(
  'sh bash zsh rb yaml yml toml',
  'def end if then fi else elif for in do done export local function case esac while return true false null',
  '#',
)
language('json jsonc', 'true false null')
function fileType(file) {
  const base = (file || '').split(/[\\/]/).pop()
  const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : ''
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : 'file'
}
function syntax(line, ext) {
  const spec = wordSets.get(ext)
  if (!spec) return esc(line)
  const tokens =
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/|--|#|[a-zA-Z_$][\w$]*|\d+(?:\.\d+)?/g
  let pos = 0,
    out = ''
  for (const token of line.matchAll(tokens)) {
    const [word] = token
    out += esc(line.slice(pos, token.index))
    if (word === spec.comment)
      return out + '<span class="comment">' + esc(line.slice(token.index)) + '</span>'
    pos = token.index + word.length
    const tag = /^["'`0-9]/.test(word)
      ? 'strong'
      : spec.keywords.has(ext === 'sql' ? word.toLowerCase() : word)
        ? 'i'
        : line[pos] === '('
          ? 'u'
          : ''
    out += tag ? '<' + tag + '>' + esc(word) + '</' + tag + '>' : esc(word)
  }
  return out + esc(line.slice(pos))
}

// Longest-path ranks preserve join dependencies even if the template is unordered.
function topology(nodes, edges, selected) {
  if (!nodes.length) return '<p class="hint">尚无节点</p>'
  // Never dereference an edge whose endpoint is missing from this node set.
  const ids = new Set(nodes.map((n) => n.id))
  edges = (edges || []).filter((e) => ids.has(e.from) && ids.has(e.to))
  const levels = new Map()
  const parents = new Map(nodes.map((n) => [n.id, []]))
  for (const { from, to } of edges) parents.get(to)?.push(from)
  for (let pass = 0; pass < nodes.length; pass++) {
    for (const n of nodes) {
      const incoming = parents.get(n.id)
      if (!levels.has(n.id) && incoming.every((p) => levels.has(p)))
        levels.set(n.id, Math.max(0, ...incoming.map((p) => levels.get(p) + 1)))
    }
    if (levels.size === nodes.length) break
  }
  if (levels.size !== nodes.length) return '<p class="error">图中存在无效依赖</p>'
  const rows = Array.from({ length: Math.max(...levels.values()) + 1 }, () => [])
  for (const n of nodes) rows[levels.get(n.id)].push(n)
  const columns = Math.max(...rows.map((row) => row.length))
  const wide = columns === 1,
    card = wide ? 172 : 104,
    pitch = card + 12,
    height = 34
  const span = edges.some((e) => levels.get(e.to) - levels.get(e.from) > 1)
  const width = Math.max(232, columns * pitch) + (span ? 18 : 0),
    total = rows.length * 56 - 4
  const points = new Map()
  rows.forEach((row, y) =>
    row.forEach((n, x) =>
      points.set(n.id, {
        x: (width - (span ? 18 : 0)) / 2 + (x - (row.length - 1) / 2) * pitch,
        y: 10 + y * 56,
        status: n.status || 'pending',
      }),
    ),
  )
  const lines = edges
    .map(({ from, to }) => {
      const a = points.get(from),
        b = points.get(to)
      const start = a.y + height,
        end = b.y - 4
      const bend = Math.min(18, Math.max(6, (end - start) / 2))
      const route =
        end - start > 40
          ? 'V' + (start + 12) + 'H' + (width - 9) + 'V' + (end - 11) + 'H' + b.x + 'V' + end
          : 'C' + a.x + ' ' + (start + bend) + ' ' + b.x + ' ' + (end - bend) + ' ' + b.x + ' ' + end
      const color =
        a.status === 'completed'
          ? 'var(--ok)'
          : a.status === 'failed' || a.status === 'cancelled'
            ? '#d64545'
            : 'var(--sub)'
      return (
        '<path d="M' +
        a.x +
        ' ' +
        start +
        route +
        '" stroke="' +
        color +
        '" fill="none"/><path d="M' +
        (b.x - 3.5) +
        ' ' +
        (end - 4) +
        'l3.5 5 3.5 -5" stroke="' +
        color +
        '" fill="none"/>'
      )
    })
    .join('')
  const buttons = nodes
    .map((n) => {
      const { x, y, status } = points.get(n.id)
      const title = n.title || n.id
      // 类型图标常驻左侧，状态用右侧色点表达（Baton 式信息骨架的目录缩略版）。
      const kindMeta = window.wyrmFlowKinds?.[n.kind] || null
      return (
        '<button type="button" data-a="node" data-v="' +
        esc(n.id) +
        '" aria-pressed="' +
        (selected === n.id) +
        '" title="' +
        esc(title + ' · ' + (kindMeta?.label || n.kind || '节点') + ' · ' + (label[status] || status)) +
        '" class="dag-node ' +
        esc(status) +
        '" style="left:' +
        (x - card / 2) +
        'px;top:' +
        y +
        'px;width:' +
        card +
        'px;height:' +
        height +
        'px">' +
        icon(kindMeta?.icon || 'box') +
        '<span class="ellipsis">' +
        esc(title) +
        '</span><b class="dag-dot ' +
        esc(status) +
        '"></b></button>'
      )
    })
    .join('')
  return (
    '<div class="dag-scroll" aria-label="工作流拓扑"><div class="dag" style="width:' +
    width +
    'px;height:' +
    total +
    'px"><svg aria-hidden="true" viewBox="0 0 ' +
    width +
    ' ' +
    total +
    '">' +
    lines +
    '</svg>' +
    buttons +
    '</div></div>'
  )
}

// Each conversation keeps its own comparison range. Only expanded files need a patch.
function patchLines(raw) {
  const lines = raw.trimEnd().split('\n')
  const first = lines.findIndex((l) => l.startsWith('@@'))
  const visible = first < 0 ? lines : lines.slice(first)
  return '<pre class="patch-lines">' + visible.slice(0, 2500).map((line) => {
    const kind = line[0] === '+' ? 'plus' : line[0] === '-' ? 'minus' : line.startsWith('@@') ? 'range' : ''
    return '<span class="' + kind + '">' + esc(line) + '</span>'
  }).join('') + '</pre>' + (visible.length > 2500 ? '<small>仅显示前 2500 行</small>' : '')
}
async function loadChanges(box) {
  const owner = id
  const base = s.worktree?.path === s.cwd && s.worktree.baseCommit
  const envId = s.environmentId || 'local'
  let state = changeSelections.get(owner)
  if (!state || state.cwd !== s.cwd || state.base !== base || state.env !== envId) {
    state = { cwd: s.cwd, env: envId, base, scope: 'uncommitted', commit: '', offset: 0, open: new Set() }
    changeSelections.set(owner, state)
  }
  // 概览/预览深链指定的文件只消费一次：展开、滚动到可见并聚焦摘要。
  const focusFile = state.focusFile || ''
  state.focusFile = ''
  const { scope, commit, offset } = state
  const params = { id: owner, scope, commit }
  const button = (key, value, label, cls = '') => '<button type="button" class="' + cls +
    '" data-change="' + key + '" data-value="' + esc(value) + '">' + label + '</button>'
  // 范围识别：工作区未提交 / 会话（Worktree 起点以来）/ 指定提交；顶部标明当前目录身份。
  const ranges = [['uncommitted', '工作区'], ...(base ? [['session', s.worktree?.path === s.cwd ? 'Worktree 成果' : '本会话']] : []), ['commit', '指定提交']]
  const scopeNote = s.worktree?.path === s.cwd
    ? icon('git-branch') + '<span class="ellipsis">Worktree · ' + esc(s.worktree.branch || '') + '</span><small>起点 ' + esc(String(base).slice(0, 8)) + '</small>'
    : icon('folder') + '<span class="ellipsis">' + esc(project(s.cwd).name) + '</span>' + (gitInfo.current ? '<small>' + esc(gitInfo.current) + '</small>' : '')
  box.innerHTML = '<div class="changes-tools"><div class="changes-tabs">' +
    ranges.map(([key, title]) => '<button type="button" data-change="scope" data-value="' + key +
      '" aria-pressed="' + (scope === key) + '">' + title + '</button>').join('') +
    '</div><button class="icon" data-change="refresh" type="button" title="刷新变更" aria-label="刷新变更">' + icon('refresh-cw') + '</button></div>' +
    '<div class="changes-scope">' + scopeNote + '</div>' +
    (scope === 'commit' ? '<div class="commit-query"><input aria-label="提交哈希" placeholder="输入提交哈希" value="' +
      esc(commit) + '">' + button('commit', '', '查看') + (commit ? button('recent', '', '最近') : '') + '</div>' : '') +
    '<div class="change-results"><p class="hint">正在读取变更…</p></div>'
  const out = box.querySelector('.change-results')
  const query = box.querySelector('input')
  const valid = () => out.isConnected && owner === id && s.cwd === state.cwd && (s.environmentId || 'local') === state.env
  const info = (text, glyph = 'info') => '<div class="changes-empty">' + icon(glyph) + '<span>' + esc(text) + '</span></div>'
  localIcons(box)
  if (query) query.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) box.querySelector('[data-change=commit]').click()
  }
  box.onclick = (e) => {
    const control = e.target.closest('[data-change]')
    if (!control || !valid()) return
    const { change, value } = control.dataset
    if (change === 'scope') state.scope = value
    if (change === 'commit') state.commit = value || query.value.trim()
    if (change === 'recent') state.commit = ''
    if (change !== 'refresh') {
      state.open.clear()
      state.offset = change === 'page' ? Number(value) : 0
      box.scrollTop = 0
    }
    void loadChanges(box)
  }
  try {
    if (scope === 'commit' && !commit) {
      const { commits } = await api('git_changes', { ...params, recent: true })
      if (!valid()) return
      out.innerHTML = commits.length ? '<p class="hint">最近提交</p>' + commits.map((c) =>
        button('commit', c.hash, '<code>' + esc(c.hash.slice(0, 7)) + '</code><span class="ellipsis">' + esc(c.subject) + '</span>', 'commit-row')).join('')
        : info('当前目录还没有提交记录。')
      localIcons(out)
      return
    }
    const { items, total } = await api('git_changes', { ...params, offset, listOnly: true })
    if (!valid()) return
    if (offset && !items.length) { state.offset = 0; return loadChanges(box) }
    const names = { A: '新增', D: '删除', M: '修改', R: '重命名', C: '复制', U: '冲突', '?': '未跟踪', T: '类型变更' }
    out.innerHTML = total ? '<div class="changes-count"><span>' + total + ' 个文件</span><span>' +
      esc(scope === 'session' ? '起点 ' + base.slice(0, 8) : commit && scope === 'commit' ? commit.slice(0, 8) : '') + '</span></div>' +
      items.map((item) => {
        const parts = item.path.split('/'), name = parts.pop()
        const status = item.status[0]
        const subtitle = [item.previous ? '原路径 ' + item.previous : parts.join('/'),
          item.staged ? '已暂存' : '', item.unstaged ? '未暂存' : ''].filter(Boolean).join(' · ')
        return '<details class="change-row"><summary>' + icon('chevron-right','arrow') +
          '<span class="grow"><b>' + esc(name) + '</b>' + (subtitle ? '<small>' + esc(subtitle) + '</small>' : '') +
          '</span><span class="change-status" data-kind="' + esc(status) + '">' + esc(names[status] || item.status) +
          '</span></summary><div class="change-patch"></div></details>'
      }).join('') + (total > 100 ? '<div class="changes-pager">' +
        (offset ? button('page', offset - 100, '上一页') : '') + (offset + 1) + '–' + (offset + items.length) + ' / ' + total +
        (offset + items.length < total ? button('page', offset + 100, '下一页') : '') + '</div>' : '')
      : info(scope === 'uncommitted' ? '当前目录没有未提交的变更。' : '此范围内没有文件变更。', 'check-circle')
    localIcons(out)
    out.querySelectorAll('.change-row').forEach((row, i) => {
      const file = items[i].path
      row.ontoggle = async () => {
        if (!valid()) return
        if (!row.open) return void state.open.delete(file)
        state.open.add(file)
        const panel = row.querySelector('.change-patch')
        if (panel.childNodes.length) return
        panel.innerHTML = '<small>读取中…</small>'
        try {
          const { items: [item] } = await api('git_changes', { ...params, file })
          if (!valid()) return
          panel.innerHTML = (item.stagedDiff ? '<small>已暂存</small>' + patchLines(item.stagedDiff) : '') +
            (item.unstagedDiff ? '<small>未暂存</small>' + patchLines(item.unstagedDiff) : '') ||
            (item.diff ? patchLines(item.diff) : '<p class="hint">' + (item.status === '??' ? '新增的未跟踪文件' : '没有可显示的文本差异') + '</p>')
          if (scope !== 'commit' && !item.status.includes('D')) panel.innerHTML += btn('openfile', '打开文件', 'outline tiny', file)
          if (item.diff) panel.innerHTML += btn('diffcomment', '评论选中行', 'tiny', file)
        } catch (error) { panel.textContent = error.message }
      }
      if (state.open.has(file)) row.open = true
    })
    if (focusFile) {
      const index = items.findIndex((x) => x.path === focusFile)
      const target = index >= 0 ? out.querySelectorAll('.change-row')[index] : null
      if (target) requestAnimationFrame(() => {
        if (!valid()) return
        target.scrollIntoView({ block: 'center' })
        const summary = target.querySelector('summary')
        if (summary) { summary.tabIndex = -1; summary.focus({ preventScroll: true }) }
        target.classList.add('flash')
        setTimeout(() => target.classList.remove('flash'), 1400)
      })
    }
  } catch (error) {
    if (!valid()) return
    // Non-Git directories and missing history are normal empty states, not errors.
    const empty = /不在 Git 仓库|没有未提交|此范围内没有/.test(error.message)
    out.innerHTML = info(empty ? '此目录不是 Git 仓库或暂无可显示的变更。' : error.message, empty ? 'folder' : 'git-branch')
    localIcons(out)
  }
}
