import { prompt, parseJson, steeringText } from './lib.mjs'

// Code-side compaction first: dedupe sources by URL and cap snippet length so
// the verification prompt never gets silently truncated mid-JSON. Oversized
// payloads are verified in batches and merged by URL, not by fragile numbering.
function compact(batches) {
  const byUrl = new Map()
  const findings = []
  for (const b of batches) {
    for (const f of b?.findings || []) {
      const urls = []
      for (const s of f.sources || []) {
        const url = String(s?.url || '').trim()
        if (!url || !/^https?:\/\//i.test(url)) continue
        if (!byUrl.has(url))
          byUrl.set(url, {
            title: String(s.title || '').slice(0, 200),
            url,
            snippet: String(s.snippet || '').slice(0, 300),
          })
        urls.push(url)
      }
      const claim = String(f.claim || '').trim().slice(0, 500)
      if (claim) findings.push({ claim, urls })
    }
  }
  return { findings, sources: [...byUrl.values()] }
}

function chunk(findings, limit) {
  const chunks = []
  let cur = [],
    size = 0
  for (const f of findings) {
    const s = JSON.stringify(f).length
    if (size + s > limit && cur.length) {
      chunks.push(cur)
      cur = []
      size = 0
    }
    cur.push(f)
    size += s
  }
  if (cur.length) chunks.push(cur)
  return chunks
}

export default async function ({ inputs }, signal, ctx) {
  const batches = inputs.flat()
  const { findings, sources } = compact(batches)
  if (!findings.length) throw Error('检索阶段没有产出任何论点')
  ctx.emitProgress({ summary: '交叉核验 ' + findings.length + ' 条论点', done: 0, total: 1 })
  const byUrl = new Map(sources.map((s) => [s.url, s]))
  const groups = chunk(findings, 40000)
  const base = prompt('verify') + steeringText(ctx)
  let done = 0
  const settled = await Promise.allSettled(
    groups.map((group) => {
      const referenced = new Set(group.flatMap((f) => f.urls))
      const subset = sources.filter((s) => referenced.has(s.url))
      const task = base + '\n\n待核验论点与来源：\n' + JSON.stringify({ findings: group, sources: subset })
      return ctx.spawnSubagent(task, { web: true }).then((text) => {
        done++
        ctx.emitProgress({ summary: '交叉核验 ' + done + '/' + groups.length + ' 批', done, total: groups.length })
        const parsed = parseJson(text)
        if (!parsed || !Array.isArray(parsed.claims)) throw Error('核验输出无法解析')
        return parsed
      })
    }),
  )
  const claims = []
  const seenClaim = new Set()
  let ok = 0
  for (const r of settled) {
    if (r.status === 'rejected') {
      ctx.logger.log('核验批次失败：' + String(r.reason).slice(0, 200))
      continue
    }
    ok++
    for (const s of r.value.sources || []) {
      const url = String(s?.url || '').trim()
      if (url && !byUrl.has(url))
        byUrl.set(url, { title: String(s.title || '').slice(0, 200), url, snippet: String(s.snippet || '').slice(0, 300) })
    }
    for (const c of r.value.claims) {
      const claim = String(c?.claim || '').trim()
      const key = claim.toLowerCase().replace(/\s+/g, '')
      if (!claim || seenClaim.has(key)) continue
      seenClaim.add(key)
      claims.push({ claim, verified: c.verified === true, urls: (c.sourceUrls || []).filter((u) => typeof u === 'string') })
    }
  }
  if (!ok) throw Error('全部核验批次失败')
  const finalSources = [...byUrl.values()].map((s, i) => ({ ...s, id: i + 1 }))
  const idByUrl = new Map(finalSources.map((s) => [s.url, s.id]))
  const finalClaims = claims.map((c) => ({
    claim: c.claim,
    verified: c.verified,
    sourceIds: [...new Set(c.urls.map((u) => idByUrl.get(u)).filter(Boolean))],
  }))
  ctx.emitProgress({
    summary: '核验完成：' + finalClaims.length + ' 条论点 / ' + finalSources.length + ' 个来源',
    done: 1,
    total: 1,
  })
  return { claims: finalClaims, sources: finalSources }
}