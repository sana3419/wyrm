import { prompt, parseJson, steeringText } from './lib.mjs'

// Partial tolerance: one flaky subquestion must not discard the paid results
// of its siblings. Below a 60% success rate the run stops rather than produce
// a silently one-sided report.
export default async function ({ inputs }, signal, ctx) {
  const questions = inputs.flat().filter((x) => typeof x === 'string' && x.trim())
  if (!questions.length) throw Error('上游没有提供子问题')
  const total = questions.length
  let done = 0
  ctx.emitProgress({ summary: '并行检索 0/' + total, done, total })
  const base = prompt('research') + steeringText(ctx)
  const tick = () => {
    done++
    ctx.emitProgress({ summary: '并行检索 ' + done + '/' + total, done, total })
  }
  const settled = await Promise.allSettled(
    questions.map((q) =>
      ctx
        .spawnSubagent(base + '\n\n子问题：' + q, { web: true })
        .then((text) => {
          const parsed = parseJson(text)
          const findings = Array.isArray(parsed?.findings) ? parsed.findings : null
          if (!findings) ctx.logger.log('子问题输出无法解析为 findings：' + q.slice(0, 60))
          return { question: q, findings: findings ?? [], parseFailed: !findings }
        })
        .finally(tick),
    ),
  )
  const results = settled.map((r, i) => {
    if (r.status === 'rejected') {
      ctx.logger.log('子问题检索失败：' + questions[i].slice(0, 60) + ' · ' + String(r.reason).slice(0, 200))
      return { question: questions[i], findings: [], error: String(r.reason).slice(0, 300) }
    }
    return r.value
  })
  const ok = results.filter((r) => !r.error && !r.parseFailed).length
  if (ok === 0) throw Error('全部子问题检索失败')
  if (ok / total < 0.6)
    throw Error('检索成功率不足 60%（' + ok + '/' + total + '），中止以免产出片面报告')
  const found = results.reduce((n, r) => n + r.findings.length, 0)
  ctx.logger.log('检索完成：' + ok + '/' + total + ' 个子问题，' + found + ' 条论点')
  ctx.emitProgress({
    summary: '检索完成 ' + ok + '/' + total + (ok < total ? '（' + (total - ok) + ' 个失败）' : ''),
    done: total,
    total,
  })
  return results
}