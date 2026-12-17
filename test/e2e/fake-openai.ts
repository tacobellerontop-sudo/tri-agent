// A tiny OpenAI-compatible chat completions server for end-to-end tests.
// The model id picks the behaviour: "*-500", "*-401", "*-empty", "*-hang",
// "*-cut" (stream dropped mid-reply); anything else streams a fixed reply.
import * as http from 'http'

export const REPLY = 'Hello from the fake model!'

export interface FakeServer {
  url: string
  /** Bodies of the chat completion requests received. */
  requests: any[]
  close(): Promise<void>
}

export function startFakeOpenAI(apiKey?: string): Promise<FakeServer> {
  const requests: any[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const json = (status: number, obj: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers })
        res.end(JSON.stringify(obj))
      }
      if (req.url?.endsWith('/models')) return json(200, { object: 'list', data: [{ id: 'fake-model', object: 'model' }] })
      if (apiKey && req.headers.authorization !== `Bearer ${apiKey}`) return json(401, { error: { message: 'Invalid API key', type: 'invalid_request_error' } })
      let j: any = {}
      try { j = JSON.parse(body) } catch {}
      requests.push(j)
      const model = String(j.model ?? '')
      if (model.endsWith('-hang')) return
      if (model.endsWith('-500')) return json(500, { error: { message: 'upstream exploded', type: 'server_error' } })
      if (model.endsWith('-401')) return json(401, { error: { message: 'Invalid API key', type: 'invalid_request_error' } })
      const chunk = (o: any) => res.write('data: ' + JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, ...o }) + '\n\n')
      if (!j.stream) {
        return json(200, { id: 'c1', object: 'chat.completion', model, choices: [{ index: 0, message: { role: 'assistant', content: REPLY }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (model.endsWith('-empty')) {
        chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
        return res.end('data: [DONE]\n\n')
      }
      chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
      if (model.endsWith('-cut')) {
        chunk({ choices: [{ index: 0, delta: { content: 'partial ' } }] })
        return setTimeout(() => res.socket?.destroy(), 200)
      }
      for (const w of REPLY.split(' ')) chunk({ choices: [{ index: 0, delta: { content: w + ' ' } }] })
      chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
      res.end('data: [DONE]\n\n')
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number }
      resolve({
        url: `http://127.0.0.1:${addr.port}/v1`,
        requests,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) }),
      })
    })
  })
}
