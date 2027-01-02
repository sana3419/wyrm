// 同一处理器：Agent 工具与 Flow 节点共用。输入 {results:[{url,title,...}]}，输出去重列表+计数。
export default async function (data, signal, ctx) {
  const results = data?.params?.results || data?.inputs?.results || []
  const seen = new Set()
  const out = []
  for (const r of results) {
    const url = r?.url
    if (url && !seen.has(url)) { seen.add(url); out.push(r) }
  }
  return { count: out.length, results: out }
}
