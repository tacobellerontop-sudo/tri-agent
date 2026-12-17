// Reads the event stream of the HTTP server that `opencode acp --port N`
// runs beside its ACP connection. ACP stays the chat protocol; this stream
// only adds what ACP leaves out, mainly "retrying a failed model call".
// The server is bound to 127.0.0.1 and protected with a per-launch password
// (OPENCODE_SERVER_PASSWORD), so other programs on the PC can't drive it.
import * as http from 'http'
import * as net from 'net'
import { randomBytes } from 'crypto'
import { splitLines } from '../agent-args'

/** A free TCP port on 127.0.0.1. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      srv.close(() => (addr && typeof addr === 'object' ? resolve(addr.port) : reject(new Error('no port'))))
    })
  })
}

export const serverPassword = () => randomBytes(24).toString('base64url')

/**
 * Parse server-sent events. Feed it chunks; it calls onEvent with each
 * `data:` payload parsed as JSON (opencode sends one JSON object per event).
 */
export function sseParser(onEvent: (ev: any) => void) {
  let buf = ''
  let data: string[] = []
  return (chunk: string) => {
    const { lines, rest } = splitLines(buf + chunk)
    buf = rest
    for (const line of lines) {
      if (line === '') {
        if (data.length) {
          try { onEvent(JSON.parse(data.join('\n'))) } catch {}
        }
        data = []
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).replace(/^ /, ''))
      }
    }
  }
}

/**
 * Follow http://127.0.0.1:port/event until stopped, reconnecting (the server
 * starts a moment after the process, and may drop the stream). Returns a stop
 * function.
 */
export function followEvents(port: number, password: string, onEvent: (ev: any) => void): () => void {
  let stopped = false
  let req: http.ClientRequest | null = null
  let timer: NodeJS.Timeout | null = null
  let delay = 300

  const again = () => {
    if (stopped) return
    timer = setTimeout(connect, delay)
    delay = Math.min(delay * 2, 5000)
  }

  const connect = () => {
    if (stopped) return
    // One reconnect per connection, however many of end/error/close fire.
    let retried = false
    const retry = () => {
      if (retried) return
      retried = true
      again()
    }
    req = http.get({
      host: '127.0.0.1',
      port,
      path: '/event',
      headers: {
        accept: 'text/event-stream',
        authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64'),
      },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        return retry()
      }
      delay = 300
      res.setEncoding('utf8')
      res.on('data', sseParser(onEvent))
      res.on('end', retry)
      res.on('close', retry)
      res.on('error', () => {})
    })
    req.on('error', retry)
  }

  connect()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    req?.destroy()
  }
}
