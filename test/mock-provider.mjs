// 本地模拟模型供应商：OpenAI Chat Completions / Responses / Anthropic Messages / 模型发现。
// 记录真实收到的请求（含图片/工具），返回流式文本/工具调用。不消耗真实额度。
import http from 'node:http'

export function startMockProvider({ port = 0 } = {}) {
  const requests = []
  let mode = 'text' // text | tool | error | timeout
  let reply = 'MOCK_REPLY'
  let toolCallOnce = false
  let toolName = 'read', toolArgs = { path: 'a.txt' }
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const json = body ? JSON.parse(body) : {}
    const url = req.url
    if (url.endsWith('/models') && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ data: [ { id: 'mock-model', display_name: 'Mock Model', provider: 'mock', upstream_model: 'mock-up', supports_1m: true, max_input_tokens: 123456, max_output_tokens: 3456, input_modalities: ['text', 'image'] } ] }))
    }
    if (req.method === 'POST' && (url.includes('/chat/completions') || url.includes('/responses') || url.includes('/messages'))) {
      const hasImage = JSON.stringify(json).includes('image_url') || JSON.stringify(json).includes('"type":"image"') || JSON.stringify(json).includes('base64')
      const hasToolResult = JSON.stringify(json).includes('tool_result') || JSON.stringify(json).includes('"role":"tool"')
      requests.push({ url, hasImage, hasToolResult, model: json.model, messages: json.messages || json.input || json.contents })
      if (mode === 'error') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'mock error' } })) }
      if (mode === 'timeout') { return } // never respond
      const anthropic = url.includes('/messages')
      const wantTool = mode === 'tool' && !toolCallOnce && !hasToolResult
      if (wantTool) toolCallOnce = true
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      if (anthropic) {
        if (wantTool) {
          send({ type: 'message_start', message: { id: 'm1', model: json.model, role: 'assistant', content: [] } })
          send({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu1', name: toolName, input: toolArgs } })
          send({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(toolArgs) } })
          send({ type: 'content_block_stop', index: 0 })
          send({ type: 'message_delta', delta: { stop_reason: 'tool_use' } })
          send({ type: 'message_stop' })
        } else {
          send({ type: 'message_start', message: { id: 'm1', model: json.model, role: 'assistant', content: [] } })
          send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
          for (const t of [reply]) send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } })
          send({ type: 'content_block_stop', index: 0 })
          send({ type: 'message_delta', delta: { stop_reason: 'end_turn' } })
          send({ type: 'message_stop' })
        }
      } else {
        if (wantTool) {
          send({ id: 'c1', object: 'chat.completion.chunk', model: json.model, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'tu1', type: 'function', function: { name: toolName, arguments: JSON.stringify(toolArgs) } }] }, finish_reason: null }] })
          send({ id: 'c1', object: 'chat.completion.chunk', model: json.model, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
        } else {
          send({ id: 'c1', object: 'chat.completion.chunk', model: json.model, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })
          for (const t of [reply]) send({ id: 'c1', object: 'chat.completion.chunk', model: json.model, choices: [{ index: 0, delta: { content: t }, finish_reason: null }] })
          send({ id: 'c1', object: 'chat.completion.chunk', model: json.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
        }
        res.write('data: [DONE]\n\n')
      }
      return res.end()
    }
    res.writeHead(404); res.end()
  })
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        requests,
        setMode: (m) => { mode = m; toolCallOnce = false },
        setToolCall: (name, args = {}) => { mode = 'tool'; toolCallOnce = false; toolName = name; toolArgs = args || {} },
        setReply: (text) => { reply = String(text) },
        close: () => new Promise((r) => server.close(r)),
      })
    })
  })
}