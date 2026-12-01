// Claude Code in print mode with stream-json on both stdin and stdout: the same
// protocol the Claude Agent SDK uses. Permission prompts arrive as
// `can_use_tool` control requests because of --permission-prompt-tool stdio.
import { looksLikeAuthError } from '../../shared/chat'
import { contentToText, describeInput, type AdapterIO, type AdapterOptions, type AgentAdapter } from './adapter'

interface PendingPermission {
  input: Record<string, unknown>
  suggestions?: unknown[]
}

export class ClaudeAdapter implements AgentAdapter {
  private reqSeq = 0
  /** Assistant message ids whose text already arrived as stream deltas. */
  private streamed = new Set<string>()
  private newText = false
  private newThinking = false
  private pending = new Map<string, PendingPermission>()

  constructor(private opts: AdapterOptions, private io: AdapterIO) {}

  args(): string[] {
    const a = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-prompt-tool', 'stdio',
    ]
    if (this.opts.model && this.opts.model !== 'default') a.push('--model', this.opts.model)
    if (this.opts.resume) a.push('--resume', this.opts.resume)
    return a
  }

  start() {
    this.control({ subtype: 'initialize' })
  }

  prompt(text: string) {
    this.io.emit({ type: 'busy', busy: true })
    this.io.write({
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
    })
  }

  interrupt() {
    for (const id of [...this.pending.keys()]) this.answer(id, 'deny')
    this.control({ subtype: 'interrupt' })
  }

  answer(requestId: string, optionId: string) {
    const p = this.pending.get(requestId)
    if (!p) return
    this.pending.delete(requestId)
    let response: Record<string, unknown>
    let label: string
    if (optionId === 'allow' || optionId === 'always') {
      response = { behavior: 'allow', updatedInput: p.input }
      if (optionId === 'always' && p.suggestions?.length) response.updatedPermissions = p.suggestions
      label = optionId === 'always' ? 'Always allowed' : 'Allowed'
    } else {
      response = { behavior: 'deny', message: 'The user denied this action.' }
      label = 'Denied'
    }
    this.io.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
    this.io.emit({ type: 'permission-resolved', requestId, choice: label })
  }

  handle(msg: any) {
    switch (msg?.type) {
      case 'system':
        if (msg.subtype === 'init' && msg.session_id) this.io.emit({ type: 'session', sessionId: msg.session_id })
        return
      case 'stream_event':
        if (msg.parent_tool_use_id) return // a subagent's inner stream
        return this.onStreamEvent(msg.event)
      case 'assistant':
        if (msg.parent_tool_use_id) return
        return this.onAssistant(msg.message)
      case 'user':
        if (msg.parent_tool_use_id) return
        return this.onUser(msg.message)
      case 'result':
        this.io.emit({ type: 'busy', busy: false })
        if (typeof msg.subtype === 'string' && msg.subtype.startsWith('error')) {
          const text = Array.isArray(msg.errors) && msg.errors.length ? msg.errors.join('\n') : `Claude stopped (${msg.subtype})`
          this.io.emit({ type: 'notice', level: 'error', text, auth: looksLikeAuthError(text) })
        }
        return
      case 'control_request':
        return this.onControlRequest(msg)
      case 'control_cancel_request':
        if (this.pending.delete(msg.request_id)) {
          this.io.emit({ type: 'permission-resolved', requestId: msg.request_id, choice: 'cancelled' })
        }
        return
    }
  }

  private onStreamEvent(ev: any) {
    if (!ev) return
    if (ev.type === 'message_start' && ev.message?.id) {
      this.streamed.add(ev.message.id)
    } else if (ev.type === 'content_block_start') {
      if (ev.content_block?.type === 'text') this.newText = true
      if (ev.content_block?.type === 'thinking') this.newThinking = true
    } else if (ev.type === 'content_block_delta') {
      const d = ev.delta
      if (d?.type === 'text_delta' && d.text) {
        this.io.emit({ type: 'text', text: d.text, newBlock: this.newText })
        this.newText = false
      } else if (d?.type === 'thinking_delta' && d.thinking) {
        this.io.emit({ type: 'thinking', text: d.thinking, newBlock: this.newThinking })
        this.newThinking = false
      }
    }
  }

  private onAssistant(message: any) {
    if (!message) return
    const blocks: any[] = Array.isArray(message.content) ? message.content : []
    // Errors (no credits, not logged in...) come as a synthetic message that
    // was never streamed. Show them as a notice rather than as Claude talking.
    if (message.model === '<synthetic>') {
      const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim()
      if (text) this.io.emit({ type: 'notice', level: 'error', text, auth: looksLikeAuthError(text) })
      return
    }
    const wasStreamed = message.id && this.streamed.has(message.id)
    for (const b of blocks) {
      if (b?.type === 'tool_use') {
        this.io.emit({ type: 'tool', toolId: b.id, name: b.name, input: b.input, status: 'running' })
      } else if (!wasStreamed && b?.type === 'text' && b.text) {
        this.io.emit({ type: 'text', text: b.text, newBlock: true })
      }
    }
  }

  private onUser(message: any) {
    const blocks: any[] = Array.isArray(message?.content) ? message.content : []
    for (const b of blocks) {
      if (b?.type !== 'tool_result') continue
      this.io.emit({
        type: 'tool',
        toolId: b.tool_use_id,
        status: b.is_error ? 'error' : 'done',
        output: contentToText(b.content),
      })
    }
  }

  private onControlRequest(msg: any) {
    const req = msg.request ?? {}
    if (req.subtype === 'can_use_tool') {
      const input = (req.input ?? {}) as Record<string, unknown>
      const suggestions = Array.isArray(req.permission_suggestions) ? req.permission_suggestions : undefined
      this.pending.set(msg.request_id, { input, suggestions })
      const options = [
        { id: 'allow', label: 'Allow', kind: 'allow' as const },
        ...(suggestions?.length ? [{ id: 'always', label: 'Always allow', kind: 'allow-always' as const }] : []),
        { id: 'deny', label: 'Deny', kind: 'deny' as const },
      ]
      this.io.emit({
        type: 'permission',
        requestId: msg.request_id,
        title: `Allow ${req.display_name || req.tool_name}?`,
        detail: req.decision_reason ? `${describeInput(input) ?? ''}\n\n${stripAnsi(req.decision_reason)}`.trim() : describeInput(input),
        options,
      })
      return
    }
    // Anything else we can't serve (hooks, MCP over stdio...): say so rather
    // than leaving Claude waiting forever.
    this.io.write({
      type: 'control_response',
      response: { subtype: 'error', request_id: msg.request_id, error: `tri-agent doesn't handle ${req.subtype}` },
    })
  }

  private control(request: Record<string, unknown>) {
    this.io.write({ type: 'control_request', request_id: `tri-${++this.reqSeq}`, request })
  }
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
}
