import { prompt, parseJson, asList, steeringText } from './lib.mjs'

export default async function ({ params }, signal, ctx) {
  const question = String(params.question || ctx?.params?.question || '').trim()
  if (!question) throw Error('请在运行参数中提供 question（研究问题）')
  const cap = Number(params.maxQuestions || ctx?.params?.maxQuestions) || 0
  ctx.emitProgress({ summary: '正在拆解研究问题', done: 0, total: 1 })
  const task =
    prompt('decompose') +
    steeringText(ctx) +
    '\n\n研究问题：' +
    question +
    (cap > 0 ? '\n子问题数量不超过 ' + cap + ' 个。' : '')
  const text = await ctx.spawnSubagent(task, {})
  const list = asList(parseJson(text))
    .map((x) => (typeof x === 'string' ? x.trim() : String(x?.question || x?.title || '').trim()))
    .filter(Boolean)
  if (!list.length) throw Error('规划子代理未返回子问题列表：' + text.slice(0, 300))
  const final = cap > 0 ? list.slice(0, cap) : list
  ctx.emitProgress({ summary: '已拆解 ' + final.length + ' 个子问题', done: 1, total: 1 })
  return final
}