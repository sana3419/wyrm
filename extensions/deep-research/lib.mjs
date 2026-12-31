import fs from 'node:fs'

export function prompt(name) {
  return fs.readFileSync(new URL('./prompts/' + name + '.md', import.meta.url), 'utf8')
}

// Models wrap JSON in prose or fences, and sometimes emit several fenced
// blocks. Try every candidate whole first, then bracket-scan with backoff so
// stray brackets in surrounding prose do not defeat extraction.
export function parseJson(text) {
  if (typeof text !== 'string') return text ?? null
  const candidates = []
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) candidates.push(m[1].trim())
  candidates.push(text.trim())
  for (const body of candidates) {
    try {
      return JSON.parse(body)
    } catch {}
    const start = body.search(/[[{]/)
    if (start < 0) continue
    const close = body[start] === '[' ? ']' : '}'
    let end = body.lastIndexOf(close)
    for (let tries = 0; tries < 24 && end > start; tries++) {
      try {
        return JSON.parse(body.slice(start, end + 1))
      } catch {}
      end = body.lastIndexOf(close, end - 1)
    }
  }
  return null
}

export function asList(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value]
}

export function steeringText(ctx) {
  const list = ctx?.params?.steering
  return Array.isArray(list) && list.length ? '\n\n用户补充方向（优先采纳）：\n' + list.map((s) => '- ' + s).join('\n') : ''
}