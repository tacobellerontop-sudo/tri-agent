// opencode via the Agent Client Protocol (`opencode acp`): JSON-RPC 2.0 over
// stdio. We're the client: we create or load a session, send prompts, stream
// `session/update` notifications, and answer `session/request_permission`.
import type { ModelOption, PermissionModeOption, PermissionOption, ToolStatus } from '../../shared/chat'

const ACP_MODES: PermissionModeOption[] = [
  { id: 'ask', label: 'Ask', description: 'Asks before anything its own rules mark as needing approval.' },
  { id: 'auto', label: 'Auto-approve', description: 'tri-agent says yes to every approval opencode asks for.', danger: true },
  { id: 'plan', label: 'Plan', description: "Uses opencode's plan agent: reads and plans, doesn't edit." },
]
import { looksLikeAuthError } from '../../shared/chat'
import { contentToText, type AdapterIO, type AdapterOptions, type AgentAdapter } from './adapter'

type Pending = { method: string; resolve: (result: any) => void; reject: (err: { code?: number; message: string }) => void }

export class AcpAdapter implements AgentAdapter {
  private seq = 0
  private calls = new Map<number, Pending>()
  private sessionId: string | null = null
  /** Prompts typed before the session was ready, or while a prompt was running. */
  private queued: string[] = []
  /** A session/prompt call is in flight. */
  private running = false
  /** session/load replays history as updates; we already have it, so drop them. */
  private loading = false
  private permissions = new Map<string, number | string>()
  /** Config option ids for the model and the thinking level, as the agent names them. */
  private modelConfigId = 'model'
  private effortConfigId: string | null = null
  /** opencode's agent selector ("build" / "plan"), when it offers one. */
  private agentModeConfigId: string | null = null
  private agentModeCurrent: string | null = null
  private mode: string
  private modesSent = false

  constructor(private opts: AdapterOptions, private io: AdapterIO) {
    this.mode = opts.mode && ACP_MODES.some((m) => m.id === opts.mode) ? opts.mode : 'ask'
  }

  args(): string[] {
    // With a port, the HTTP server opencode runs beside ACP listens there, so
    // tri-agent can read its event stream (see serverEvent).
    return this.opts.serverPort ? ['acp', '--port', String(this.opts.serverPort)] : ['acp']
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
        const params: Record<string, unknown> = { cwd: this.opts.cwd, mcpServers: [] }
        // ACP supports system instructions at session creation (_meta.systemPrompt).
        if (this.opts.systemPrompt?.trim()) params._meta = { systemPrompt: this.opts.systemPrompt.trim() }
        res = await this.call('session/new', params)
        this.sessionId = String(res.sessionId)
      }
      this.io.emit({ type: 'session', sessionId: this.sessionId })
      this.onConfigOptions(res?.configOptions)

      const model = this.opts.model
      if (model && model !== 'default') await this.applyModel(model)
      if (this.opts.effort && this.effortConfigId) await this.applyEffort(this.opts.effort)
      if (this.mode === 'plan' && this.agentModeConfigId) await this.applyAgentMode('plan')
      if (!this.modesSent) {
        this.modesSent = true
        this.io.emit({ type: 'modes', modes: this.agentModeConfigId ? ACP_MODES : ACP_MODES.filter((m) => m.id !== 'plan'), current: this.mode })
      }

      this.flushQueued()
    } catch (e: any) {
      const text = `opencode didn't start a session: ${e?.message ?? e}`
      this.io.emit({ type: 'notice', level: 'error', text, auth: looksLikeAuthError(text) })
      this.io.emit({ type: 'busy', busy: false })
    }
  }

  /**
   * ACP has no way to add to a running prompt, so a message sent while one
   * runs waits and goes out as soon as that turn ends (or is stopped).
   */
  prompt(text: string) {
    this.io.emit({ type: 'busy', busy: true })
    if (!this.sessionId || this.running) this.queued.push(text)
    else this.sendPrompt(text)
  }

  /** Everything that waited goes out as one prompt. Returns false if nothing did. */
  private flushQueued(): boolean {
    if (!this.queued.length || !this.sessionId) return false
    this.sendPrompt(this.queued.splice(0).join('\n\n'))
    return true
  }

  private sendPrompt(text: string) {
    this.running = true
    this.lastRetryError = null
    this.turnShowedSomething = false
    this.call('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }] })
      .then((res) => {
        if (res?.stopReason === 'cancelled') this.io.emit({ type: 'notice', level: 'info', text: 'Stopped.' })
        else if (res?.stopReason === 'refusal') this.io.emit({ type: 'notice', level: 'info', text: 'The model declined to continue.' })
        else if (res?.stopReason === 'max_tokens') this.io.emit({ type: 'notice', level: 'info', text: 'The reply hit the token limit.' })
        else if (!this.turnShowedSomething) {
          // opencode ended the turn normally but nothing came back: the model
          // returned an empty reply. Without this the chat just goes idle.
          this.io.emit({ type: 'notice', level: 'info', text: 'opencode finished without a reply: the model sent back nothing. Try again, or pick another model.' })
        }
      })
      .catch((e) => {
        const text = e?.message ?? String(e)
        this.io.emit({ type: 'notice', level: 'error', text, auth: e?.code === -32000 || looksLikeAuthError(text) })
      })
      .finally(() => {
        this.running = false
        if (!this.flushQueued()) this.io.emit({ type: 'busy', busy: false })
      })
  }

  setModel(model: string) {
    if (this.sessionId) void this.applyModel(model)
  }

  setEffort(effort: string) {
    if (this.sessionId && this.effortConfigId) void this.applyEffort(effort)
  }

  setMode(mode: string) {
    if (!ACP_MODES.some((m) => m.id === mode)) return
    const wantAgent = mode === 'plan' ? 'plan' : 'build'
    const apply = this.sessionId && this.agentModeConfigId && this.agentModeCurrent !== wantAgent
      ? this.applyAgentMode(wantAgent)
      : Promise.resolve(true)
    void apply.then((ok) => {
      if (!ok) return
      this.mode = mode
      this.io.emit({ type: 'mode', mode })
    })
  }

  private async applyAgentMode(value: string): Promise<boolean> {
    try {
      const res = await this.call('session/set_config_option', { sessionId: this.sessionId, configId: this.agentModeConfigId, value })
      this.agentModeCurrent = value
      this.onConfigOptions(res?.configOptions)
      return true
    } catch (e: any) {
      this.io.emit({ type: 'notice', level: 'error', text: `Couldn't switch opencode to ${value}: ${e?.message ?? e}` })
      return false
    }
  }

  private async applyModel(model: string) {
    try {
      const res = await this.call('session/set_config_option', { sessionId: this.sessionId, configId: this.modelConfigId, value: model })
        .catch(() => this.call('session/set_model', { sessionId: this.sessionId, modelId: model }))
      this.io.emit({ type: 'model', model })
      this.onConfigOptions(res?.configOptions)
    } catch (e: any) {
      this.io.emit({ type: 'notice', level: 'error', text: `Couldn't switch to ${model}: ${e?.message ?? e}` })
    }
  }

  private async applyEffort(effort: string) {
    try {
      const res = await this.call('session/set_config_option', { sessionId: this.sessionId, configId: this.effortConfigId, value: effort })
      this.io.emit({ type: 'model', effort })
      this.onConfigOptions(res?.configOptions)
    } catch (e: any) {
      this.io.emit({ type: 'notice', level: 'error', text: `Couldn't set thinking to ${effort}: ${e?.message ?? e}` })
    }
  }

  /** ACP session config options carry the model list (and a thinking level, if the agent has one). */
  private onConfigOptions(opts: unknown) {
    if (!Array.isArray(opts)) return
    const agentMode = opts.find((o: any) => o?.category === 'mode' || o?.id === 'mode')
    if (agentMode) {
      this.agentModeConfigId = String(agentMode.id)
      if (agentMode.currentValue) this.agentModeCurrent = String(agentMode.currentValue)
    }
    const model = opts.find((o: any) => o?.category === 'model' || o?.id === 'model')
    if (!model || !Array.isArray(model.options)) return
    this.modelConfigId = String(model.id)
    const effort = opts.find((o: any) => o?.category === 'thought_level')
    this.effortConfigId = effort ? String(effort.id) : null
    const efforts = effort && Array.isArray(effort.options) ? flatOptions(effort.options).map((o) => o.value) : undefined
    this.io.emit({
      type: 'models',
      models: flatOptions(model.options).map((o) => acpModel(o, efforts)),
      current: model.currentValue ? String(model.currentValue) : undefined,
      effort: effort?.currentValue ? String(effort.currentValue) : undefined,
    })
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
  /** The failure opencode last said it's retrying, so repeated attempts don't stack notices. */
  private lastRetryError: string | null = null
  /** The running prompt has shown something (text, thinking, a tool or a notice). */
  private turnShowedSomething = false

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
    if (['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan'].includes(u?.sessionUpdate)) this.turnShowedSomething = true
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
      case 'usage_update': {
        const cost = u.cost?.currency === 'USD' && typeof u.cost.amount === 'number' ? u.cost.amount : undefined
        this.io.emit({
          type: 'usage',
          usage: {
            ...(typeof u.used === 'number' && typeof u.size === 'number' ? { context: { used: u.used, max: u.size } } : {}),
            ...(cost !== undefined ? { costUsd: cost } : {}),
          },
        })
        return
      }
      case 'session_info_update': {
        // Some opencode builds report scheduled retries here. Current ones
        // (1.19) don't, so the server event stream is the main source.
        const meta = u._meta
        if (!meta || typeof meta !== 'object' || !('opencode/retry' in meta)) return
        const retry = meta['opencode/retry']
        if (!retry) {
          this.lastRetryError = null
          return
        }
        this.onRetry(String(retry.error?.message || retry.error?.type || 'the model call failed'), Date.parse(retry.nextRetryAt))
        return
      }
      case 'config_option_update':
        this.onConfigOptions(u.configOptions)
        return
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

  /**
   * One event from the opencode server's /event stream. ACP sends nothing
   * while opencode waits to retry a failed model call (rate limits, provider
   * outages, dropped streams), and opencode keeps retrying with growing
   * delays, so without this a failing model looks like a silent hang.
   */
  serverEvent(ev: any) {
    if (!ev || typeof ev !== 'object' || !this.running) return
    const props = ev.properties ?? {}
    if (this.sessionId && props.sessionID && props.sessionID !== this.sessionId) return
    if (ev.type === 'session.status') {
      const st = props.status
      if (st?.type === 'retry') this.onRetry(String(st.message || 'the model call failed'), Number(st.next), Number(st.attempt))
    }
  }

  /** Say opencode is retrying: once per distinct failure, then again as attempts pile up. */
  private onRetry(reason: string, nextAt: number, attempt?: number) {
    const milestone = attempt !== undefined && [5, 10, 20, 50, 100].includes(attempt)
    if (reason === this.lastRetryError && !milestone) return
    this.lastRetryError = reason
    this.turnShowedSomething = true
    const wait = Number.isFinite(nextAt) ? Math.max(0, Math.round((nextAt - Date.now()) / 1000)) : null
    const which = attempt && attempt > 1 ? ` (attempt ${attempt})` : ''
    this.io.emit({
      type: 'notice',
      level: 'info',
      text: `opencode is retrying${which}: ${reason}${wait !== null ? ` (next try in ${wait}s)` : ''}. Press stop to give up.`,
    })
  }

  private onPermission(rpcId: number | string, params: any) {
    this.turnShowedSomething = true
    // Auto-approve: answer for the user with the "allow once" option.
    if (this.mode === 'auto') {
      const allow = (params?.options ?? []).find((o: any) => o?.kind === 'allow_once') ?? (params?.options ?? []).find((o: any) => String(o?.kind).startsWith('allow'))
      if (allow) {
        this.io.write({ jsonrpc: '2.0', id: rpcId, result: { outcome: { outcome: 'selected', optionId: allow.optionId } } })
        return
      }
    }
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

export function errorText(err: any): string {
  const base = String(err?.message ?? 'error')
  const data = err?.data
  if (!data || typeof data !== 'object') return base
  let text = typeof data.message === 'string' && !base.includes(data.message) ? `${base}: ${data.message}` : base
  // opencode's "service failure" errors carry what failed in data: the error
  // type, the provider's HTTP status and a retry hint. Show them, so a bare
  // "Internal error" says whether it was the provider, a rate limit, etc.
  const details: string[] = []
  if (typeof data.errorName === 'string' && data.errorName) details.push(data.errorName)
  if (typeof data.status === 'number') details.push(`HTTP ${data.status}`)
  if (typeof data.retryAfterMs === 'number' && data.retryAfterMs > 0) details.push(`retry in ${Math.ceil(data.retryAfterMs / 1000)}s`)
  if (details.length) text += ` (${details.join(', ')})`
  return text
}

/** Select options may be flat or grouped ({ group, name, options }). */
function flatOptions(options: any[]): { value: string; name: string; group?: string; description?: string }[] {
  const out: { value: string; name: string; group?: string; description?: string }[] = []
  for (const o of options) {
    if (Array.isArray(o?.options)) {
      for (const inner of o.options) out.push({ value: String(inner.value), name: String(inner.name ?? inner.value), group: String(o.name ?? o.group ?? ''), description: inner.description })
    } else if (o?.value !== undefined) {
      out.push({ value: String(o.value), name: String(o.name ?? o.value), description: o.description })
    }
  }
  return out
}

function acpModel(o: { value: string; name: string; group?: string; description?: string }, efforts?: string[]): ModelOption {
  // opencode names models "Provider/Model"; split that into heading and label.
  const slash = o.name.indexOf('/')
  return {
    id: o.value,
    label: slash > 0 && !o.group ? o.name.slice(slash + 1) : o.name,
    group: o.group || (slash > 0 ? o.name.slice(0, slash) : o.value.split('/')[0]),
    description: o.description ? String(o.description) : undefined,
    efforts,
  }
}
