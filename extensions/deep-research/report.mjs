import { prompt, steeringText } from './lib.mjs'

export default async function ({ inputs }, signal, ctx) {
  const { claims = [], sources = [] } = inputs.flat()[0] || {}
  if (!sources.length) {
    // Honest empty result instead of a fabricated report.
    const markdown =
      '# 研究报告\n\n本次检索未能获得可引用的可靠来源，无法给出有证据支持的结论。建议调整研究问题或检索词后重试。'
    ctx.emitProgress({ summary: '无可靠来源，已生成说明', done: 1, total: 1 })
    return {
      type: 'application/vnd.wyrm.report+json',
      content: JSON.stringify({ markdown, sources: [] }),
      meta: { name: '研究报告.md' },
    }
  }
  ctx.emitProgress({ summary: '正在撰写综合报告', done: 0, total: 1 })
  const task =
    prompt('synthesize') +
    steeringText(ctx) +
    '\n\n研究问题：' +
    (ctx.params?.question || '') +
    (claims.length ? '' : '\n\n注意：核验后没有留下可靠论点，请如实说明证据不足，不要编造结论。') +
    '\n\n核验结果：\n' +
    JSON.stringify({ claims, sources }).slice(0, 55000)
  let markdown = await ctx.spawnSubagent(task, {})
  // Post-validate citations: out-of-range numbers and uncited sources are
  // surfaced to the reader instead of silently trusted.
  const refs = [...markdown.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]))
  const bad = [...new Set(refs.filter((n) => n < 1 || n > sources.length))]
  const cited = new Set(refs.filter((n) => n >= 1 && n <= sources.length))
  const uncited = sources.filter((s) => !cited.has(s.id)).length
  if (bad.length) markdown += '\n\n> ⚠ 引用校验：编号 ' + bad.join('、') + ' 超出来源范围，请人工复核。'
  if (uncited) markdown += '\n\n> ⚠ 引用校验：' + uncited + ' 个来源未被正文引用。'
  const verifiedIds = new Set(claims.filter((c) => c.verified === true).flatMap((c) => c.sourceIds || []))
  const finalSources = sources.map((s) => ({ ...s, verified: s.verified === true || verifiedIds.has(s.id) }))
  ctx.writeArtifact(
    { type: 'application/vnd.wyrm.sources+json', meta: { name: 'sources.json' } },
    finalSources,
  )
  ctx.emitProgress({ summary: '报告完成', done: 1, total: 1 })
  return {
    type: 'application/vnd.wyrm.report+json',
    content: JSON.stringify({ markdown, sources: finalSources }),
    meta: { name: '研究报告.md' },
  }
}