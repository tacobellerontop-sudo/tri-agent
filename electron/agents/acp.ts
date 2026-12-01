// opencode via the Agent Client Protocol (`opencode acp`): JSON-RPC 2.0 over
// stdio. We're the client: we create or load a session, send prompts, stream
// `session/update` notifications, and answer `session/request_permission`.
import type { PermissionOption, ToolStatus } from '../../shared/chat'
import { looksLikeAuthError } from '../../shared/chat'
import { contentToText, type AdapterIO, type AdapterOptions, type AgentAdapter } from './adapter'

type Pending = { method: string; resolve: (result: any) => void; reject: (err: { code?: number; message: string }) => void }

export class AcpAdapter implements AgentAdapter {
  private seq = 0
  private calls = new Map<number, Pending>()
  private sessionId: string | null = null
  /** Prompts typed before the session was ready. */
  private queued: string[] = []
  /** session/load replays history as updates; we already have it, so drop them. */
  private loading = false
  private permissions = new Map<string, number | string>()

  constructor(private opts: AdapterOptions, private io: AdapterIO) {}

  args(): string[] {
    return ['acp']
  }

  start() {
    void this.setup()
  }

  private async setup() {
    try {
      await this.call('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      })
      let res: any = null
      if (this.opts.resume) {
        this.loading = true
        try {
          res = await this.call('session/load', { sessionId: this.opts.resume, cwd: this.opts.cwd, mcpServers: [] })
          this.sessionId = this.opts.resume
        } catch {
          this.io.emit({ type: 'notice', level: 'info', text: "opencode couldn't reload this chat's history, so it starts with fresh context." })
        } finally {
          this.loading = false
        }
      }
      if (!this.sessionId) {
        res = await this.call('session/new', { cwd: this.opts.cwd, mcpServers: [] })
        this.sessionId = String(res.sessionId)
      }
      this.io.emit({ type: 'session', sessionId: this.sessionId })

      const model = this.opts.model
      if (model && model !== 'default') {
        await this.call('session/set_config_option', { sessionId: this.sessionId, configId: 'model', value: model })
          .catch(() => this.call('session/set_model', { sessionId: this.sessionId, modelId: model }))
          .catch((e) => this.io.emit({ type: 'notice', level: 'error', text: `Couldn't switch to ${model}: ${e.message}` }))
      }

      for (const text of this.queued.splice(0)) this.sendPrompt(text)
    } catch (e: any) {
      const text = `opencode didn't start a session: ${e?.message ?? e}`
      this.io.emit({ type: 'notice', level: 'error', text, auth: looksLikeAuthError(text) })
      this.io.emit({ type: 'busy', busy: false })
    }
  }

  prompt(text: string) {
    this.io.emit({ type: 'busy', busy: true })
    if (!this.sessionId) this.queued.push(text)
    else this.sendPrompt(text)
  }

  private sendPrompt(text: string) {
    this.call('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }] })
      .then((res) => {
        if (res?.stopReason === 'cancelled') this.io.emit({ type: 'notice', level: 'info', text: 'Stopped.' })
        else if (res?.stopReason === 'refusal') this.io.emit({ type: 'notice', level: 'info', text: 'The model declined to continue.' })
        else if (res?.stopReason === 'max_tokens') this.io.emit({ type: 'notice', level: 'info', text: 'The reply hit the token limit.' })
      })
      .catch((e) => {
        const text = e?.message ?? String(e)
        this.io.emit({ type: 'notice', level: 'error', text, auth: e?.code === -32000 || looksLikeAuthError(text) })
      })
      .finally(() => this.io.emit({ type: 'busy', busy: false }))
  }

  interrupt() {
    for (const id of [...this.permissions.keys()]) this.answer(id, '__cancel')
    if (this.sessionId) this.io.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } })
  }

  answer(requestId: string, optionId: string) {
    const rpcId = this.permissions.get(requestId)
    if (rpcId === undefined) return
    this.permissions.delete(requestId)
    const outcome = optionId === '__cancel' ? { outcome: 'cancelled' } : { outcome: 'selected', optionId }
    this.io.write({ jsonrpc: '2.0', id: rpcId, result: { outcome } })
    this.io.emit({ type: 'permission-resolved', requestId, choice: optionId === '__cancel' ? 'cancelled' : (this.labels.get(requestId + '\0' + optionId) ?? optionId) })
  }

  private labels = new Map<string, string>()

  handle(msg: any) {
    if (!msg || typeof msg !== 'object') return
    // A response to one of our calls
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.calls.get(msg.id)
      if (!p) return
      this.calls.delete(msg.id)
      if (msg.error) p.reject({ code: msg.error.code, message: errorText(msg.error) })
      else p.resolve(msg.result)
      return
    }
    if (msg.method === 'session/update') {
      if (!this.loading) this.onUpdate(msg.params?.update)
      return
    }
    if (msg.method === 'session/request_permission' && msg.id !== undefined) {
      return this.onPermission(msg.id, msg.params)
    }
    // A request we don't implement (fs, terminal...): we advertised none of them.
    if (msg.id !== undefined) {
      this.io.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } })
    }
  }

  private onUpdate(u: any) {
    switch (u?.sessionUpdate) {
      case 'agent_message_chunk':
        if (u.content?.type === 'text') this.io.emit({ type: 'text', text: u.content.text })
        return
      case 'agent_thought_chunk':
        if (u.content?.type === 'text') this.io.emit({ type: 'thinking', text: u.content.text })
        return
      case 'tool_call':
      case 'tool_call_update': {
        const output = toolOutput(u.content) || (u.rawOutput !== undefined ? contentToText(u.rawOutput?.output ?? u.rawOutput) : undefined)
        this.io.emit({
          type: 'tool',
          toolId: u.toolCallId,
          name: u.sessionUpdate === 'tool_call' ? (u.kind || 'tool') : undefined,
          title: u.title || undefined,
          input: u.rawInput && Object.keys(u.rawInput).length ? u.rawInput : undefined,
          status: mapStatus(u.status),
          output: output || undefined,
        })
        return
      }
      case 'plan':
        if (Array.isArray(u.entries)) {
          this.io.emit({
            type: 'plan',
            entries: u.entries.map((e: any) => ({ content: String(e.content ?? ''), status: e.status ?? 'pending' })),
          })
        }
        return
    }
  }

  private onPermission(rpcId: number | string, params: any) {
    const requestId = `acp-${rpcId}`
    this.permissions.set(requestId, rpcId)
    const options: PermissionOption[] = (params?.options ?? []).map((o: any) => {
      this.labels.set(requestId + '\0' + o.optionId, o.name)
      return {
        id: String(o.optionId),
        label: String(o.name ?? o.optionId),
        kind: o.kind === 'allow_once' ? 'allow' : o.kind === 'allow_always' ? 'allow-always' : String(o.kind).startsWith('reject') ? 'deny' : 'neutral',
      }
    })
    const tc = params?.toolCall ?? {}
    const raw = tc.rawInput
    this.io.emit({
      type: 'permission',
      requestId,
      title: tc.title ? `Allow: ${tc.title}?` : 'Allow this action?',
      detail: raw && typeof raw === 'object' ? (raw.command || raw.filePath || raw.path || undefined) : undefined,
      options,
    })
  }

  private call(method: string, params: unknown): Promise<any> {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.calls.set(id, { method, resolve, reject })
      this.io.write({ jsonrpc: '2.0', id, method, params })
    })
  }
}

function mapStatus(s: unknown): ToolStatus | undefined {
  if (s === 'completed') return 'done'
  if (s === 'failed') return 'error'
  if (s === 'pending' || s === 'in_progress') return 'running'
  return undefined
}

function toolOutput(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .map((c: any) => {
      if (c?.type === 'content') return contentToText(c.content)
      if (c?.type === 'diff') return `${c.path}\n` + unifiedish(c.oldText ?? '', c.newText ?? '')
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

/** Lines only in the old text marked "-", only in the new text "+". Cheap and good enough for a card. */
function unifiedish(oldText: string, newText: string): string {
  const a = oldText.split('\n')
  const b = newText.split('\n')
  const inB = new Set(b)
  const inA = new Set(a)
  return [...a.filter((l) => !inB.has(l)).map((l) => '- ' + l), ...b.filter((l) => !inA.has(l)).map((l) => '+ ' + l)].join('\n')
}

function errorText(err: any): string {
  const base = String(err?.message ?? 'error')
  const data = err?.data
  if (data && typeof data === 'object' && typeof data.message === 'string' && !base.includes(data.message)) return `${base}: ${data.message}`
  return base
}
