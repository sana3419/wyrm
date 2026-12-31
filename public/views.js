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
registerArtifactView('text/markdown', (a) => '<div class="md">' + rich(artifactText(a)) + '</div>')
registerArtifactView('application/json', (a) => {
  const value = typeof a.content === 'string' ? JSON.parse(a.content) : a.content
  return '<pre class="output">' + esc(JSON.stringify(value, null, 2)) + '</pre>'
})
registerArtifactView('text/*', plainArtifact)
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
    if (tag === 'img') return '<img class="media" alt="' + esc(artifactName(a)) + '" src="' + esc(src) + '">'
    return '<' + tag + ' class="media" controls preload="metadata" src="' + esc(src) + '"></' + tag + '>'
  })
}
// Rendered previews are memoized: full-state snapshots no longer re-run
// marked+DOMPurify over every historical report on every event.
const previewCache = new Map()
function artifactPreview(a) {
  const mime = artifactMime(a)
  const c = a.content
  const sig =
    (a.id || '') + '|' + mime + '|' +
    (typeof c === 'string' ? c.length + ':' + c.slice(0, 24) + ':' + c.slice(-24) : JSON.stringify(c)?.length)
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
  previewCache.set(sig, html)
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
    card = wide ? 178 : 104,
    pitch = card + 12,
    height = 46
  const span = edges.some((e) => levels.get(e.to) - levels.get(e.from) > 1)
  const width = Math.max(232, columns * pitch) + (span ? 18 : 0),
    total = rows.length * 78 - 8
  const points = new Map()
  rows.forEach((row, y) =>
    row.forEach((n, x) =>
      points.set(n.id, {
        x: (width - (span ? 18 : 0)) / 2 + (x - (row.length - 1) / 2) * pitch,
        y: 12 + y * 78,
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
      const route =
        end - start > 40
          ? 'V' + (start + 12) + 'H' + (width - 9) + 'V' + (end - 11) + 'H' + b.x + 'V' + end
          : 'C' + a.x + ' ' + (start + 18) + ' ' + b.x + ' ' + (end - 18) + ' ' + b.x + ' ' + end
      const color =
        a.status === 'completed'
          ? '#20a47a'
          : a.status === 'failed' || a.status === 'cancelled'
            ? '#d64545'
            : '#adb4c6'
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
      return (
        '<button type="button" data-a="node" data-v="' +
        esc(n.id) +
        '" aria-pressed="' +
        (selected === n.id) +
        '" title="' +
        esc(title + ' · ' + (label[status] || status)) +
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
        icon(status === 'completed' ? 'circle-check' : symbol[status] || 'box') +
        '<span class="ellipsis">' +
        esc(title) +
        '</span></button>'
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
