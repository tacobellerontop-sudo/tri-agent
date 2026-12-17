// pi in RPC mode (`pi --mode rpc`): commands in, events out, as JSON lines.
// pi has no tool-permission system, but extensions can ask the user to pick or
// confirm something; those become permission cards.
import { decodeAnswers, looksLikeAuthError, type ModelOption } from '../../shared/chat'
import { contentToText, type AdapterIO, type AdapterOptions, type AgentAdapter } from './adapter'

export class PiAdapter implements AgentAdapter {
  private seq = 0
  private newText = false
  private newThinking = false
  private dialogs = new Map<string, 'select' | 'confirm' | 'input'>()
  // Question text of open input dialogs, to find their answer.
  private inputs = new Map<string, string>()
  private models: ModelOption[] = []
  private current?: string
  private thinking?: string
  /** A prompt is running (from sending it until agent_end). */
  private busy = false
  /** Command ids of prompts sent as steering, with their text, until pi accepts them. */
  private steers = new Map<string, string>()
  /** Steering pi refused (an older pi): sent as one prompt once the run ends. */
  private followUps: string[] = []
  /** The running prompt has shown something (text, thinking, a tool or a notice). */
  private turnShowedSomething = false
  /** This pi sends agent_settled, so agent_end no longer ends a prompt. */
  private sawSettled = false

  constructor(private opts: AdapterOptions, private io: AdapterIO) {}

  args(): string[] {
    const a = ['--mode', 'rpc']
    if (this.opts.model && this.opts.model !== 'default') a.push('--model', this.opts.model)
    if (this.opts.effort) a.push('--thinking', this.opts.effort)
    // Session instructions go in a file (pi reads a path's contents), which
    // keeps newlines and quotes out of the Windows command line.
    if (this.opts.systemPromptFile) a.push('--append-system-prompt', this.opts.systemPromptFile)
    if (this.opts.resume) a.push('--session', this.opts.resume)
    return a
  }

  start() {
    // Learn the session file early so even an unanswered first prompt can be resumed.
    this.command({ type: 'get_state' })
    this.command({ type: 'get_available_models' })
    this.io.emit({
      type: 'modes',
      modes: [{ id: 'full', label: 'Full access', description: "pi has no permission system: it runs tools without asking." }],
      current: 'full',
    })
  }

  setModel(model: string) {
    const slash = model.indexOf('/')
    if (slash < 0) return
    this.command({ type: 'set_model', provider: model.slice(0, slash), modelId: model.slice(slash + 1) })
  }

  setMode(_mode: string) {
    // pi has a single mode: it never asks before running tools.
  }

  setEffort(effort: string) {
    this.command({ type: 'set_thinking_level', level: effort })
    this.thinking = effort
  }

  /**
   * Send a prompt. While pi is running one, the message goes in as steering:
   * pi delivers it once the current tool calls finish, inside the same run.
   */
  prompt(text: string) {
    if (this.busy) {
      const id = this.command({ type: 'prompt', message: text, streamingBehavior: 'steer' })
      this.steers.set(id, text)
      return
    }
    this.setBusy(true)
    this.turnShowedSomething = false
    this.command({ type: 'prompt', message: text })
  }

  private setBusy(busy: boolean) {
    if (busy === this.busy) return
    this.busy = busy
    this.io.emit({ type: 'busy', busy })
  }

  /** pi is done with the prompt and won't continue on its own. */
  private finishRun(aborted: boolean) {
    if (this.busy) {
      if (!aborted && !this.turnShowedSomething) {
        // The model sent back nothing at all. Without this the chat just goes idle.
        this.notice('info', 'pi finished without a reply: the model sent back nothing. Try again, or pick another model.')
      }
      this.setBusy(false)
      this.flushFollowUps()
    }
    this.command({ type: 'get_state' })
    this.command({ type: 'get_session_stats' })
  }

  private notice(level: 'info' | 'error', text: string) {
    this.turnShowedSomething = true
    this.io.emit({ type: 'notice', level, text, ...(level === 'error' ? { auth: looksLikeAuthError(text) } : {}) })
  }

  interrupt() {
    for (const id of [...this.dialogs.keys()]) this.answer(id, '__cancel')
    this.command({ type: 'abort' })
  }

  answer(requestId: string, optionId: string) {
    const kind = this.dialogs.get(requestId)
    if (!kind) return
    this.dialogs.delete(requestId)
    if (optionId === '__cancel') {
      this.inputs.delete(requestId)
      this.io.write({ type: 'extension_ui_response', id: requestId, cancelled: true })
      this.io.emit({ type: 'permission-resolved', requestId, choice: 'cancelled' })
    } else if (kind === 'input') {
      const answers = decodeAnswers(optionId)
      const value = answers ? (answers[this.inputs.get(requestId) ?? ''] ?? Object.values(answers)[0] ?? '') : optionId
      this.inputs.delete(requestId)
      this.io.write({ type: 'extension_ui_response', id: requestId, value })
      this.io.emit({ type: 'permission-resolved', requestId, choice: value || '(empty)' })
    } else if (kind === 'confirm') {
      this.io.write({ type: 'extension_ui_response', id: requestId, confirmed: optionId === 'yes' })
      this.io.emit({ type: 'permission-resolved', requestId, choice: optionId === 'yes' ? 'Yes' : 'No' })
    } else {
      this.io.write({ type: 'extension_ui_response', id: requestId, value: optionId })
      this.io.emit({ type: 'permission-resolved', requestId, choice: optionId })
    }
  }

  handle(msg: any) {
    switch (msg?.type) {
      case 'response': {
        const steer = msg.id !== undefined ? this.steers.get(String(msg.id)) : undefined
        if (steer !== undefined) this.steers.delete(String(msg.id))
        if (steer !== undefined && msg.success === false) {
          // pi without steering support (or the run ended meanwhile): send it after.
          this.followUps.push(steer)
          if (!this.busy) this.flushFollowUps()
          return
        }
        if (msg.success === false) {
          this.notice('error', String(msg.error ?? `pi rejected ${msg.command}`))
          if (msg.command === 'prompt') this.setBusy(false)
        } else if (msg.command === 'prompt' && msg.data?.disposition === 'handled') {
          // An extension command consumed it: no run starts, so nothing will end one.
          this.turnShowedSomething = true
          this.setBusy(false)
        } else if (msg.command === 'get_state') {
          const id = msg.data?.sessionFile || msg.data?.sessionId
          if (id) this.io.emit({ type: 'session', sessionId: String(id) })
          const m = msg.data?.model
          const cur = m?.provider && m?.id ? `${m.provider}/${m.id}` : undefined
          if (cur !== this.current || msg.data?.thinkingLevel !== this.thinking) {
            this.current = cur
            this.thinking = msg.data?.thinkingLevel
            this.io.emit({ type: 'model', model: cur, effort: this.thinking })
          }
        } else if (msg.command === 'get_available_models' && Array.isArray(msg.data?.models)) {
          this.models = msg.data.models.map(piModel)
          this.io.emit({ type: 'models', models: this.models, current: this.current, effort: this.thinking })
        } else if (msg.command === 'set_model' && msg.data?.provider) {
          this.current = `${msg.data.provider}/${msg.data.id}`
          this.io.emit({ type: 'model', model: this.current })
        } else if (msg.command === 'get_session_stats' && msg.data) {
          const cu = msg.data.contextUsage
          this.io.emit({
            type: 'usage',
            usage: {
              ...(cu && typeof cu.tokens === 'number' && cu.contextWindow ? { context: { used: cu.tokens, max: cu.contextWindow } } : {}),
              ...(typeof msg.data.cost === 'number' ? { costUsd: msg.data.cost } : {}),
            },
          })
        } else if (msg.command === 'set_thinking_level') {
          this.io.emit({ type: 'model', effort: this.thinking })
        }
        return
      }
      case 'agent_start':
        this.setBusy(true)
        return
      case 'agent_end':
        // pi retries a failed model call as a new run: stay busy through it.
        // Newer pi also sends agent_settled once it won't continue on its own;
        // older pi only has agent_end.
        if (!msg.willRetry && !this.sawSettled) this.finishRun(false)
        return
      case 'agent_settled':
        this.sawSettled = true
        this.finishRun(!!msg.aborted)
        return
      case 'message_update':
        return this.onDelta(msg.assistantMessageEvent)
      case 'message_end': {
        const m = msg.message
        if (m?.role !== 'assistant') return
        if (m.stopReason === 'error') {
          this.notice('error', String(m.errorMessage || 'pi hit an error'))
        } else if (m.stopReason === 'aborted') {
          this.notice('info', 'Stopped.')
        }
        return
      }
      case 'tool_execution_start':
        this.turnShowedSomething = true
        this.io.emit({ type: 'tool', toolId: msg.toolCallId, name: msg.toolName, input: msg.args, status: 'running' })
        return
      case 'tool_execution_update':
        this.io.emit({ type: 'tool', toolId: msg.toolCallId, output: contentToText(msg.partialResult?.content) })
        return
      case 'tool_execution_end':
        this.io.emit({
          type: 'tool',
          toolId: msg.toolCallId,
          status: msg.isError ? 'error' : 'done',
          output: contentToText(msg.result?.content),
        })
        return
      case 'auto_retry_start': {
        // pi retries failed model calls (overload, rate limits, dropped streams) on its own.
        const of = msg.maxAttempts ? ` of ${msg.maxAttempts}` : ''
        const wait = typeof msg.delayMs === 'number' ? ` in ${Math.round(msg.delayMs / 1000)}s` : ''
        this.notice('info', `pi is retrying (attempt ${msg.attempt ?? '?'}${of}${wait}): ${String(msg.errorMessage || 'the model call failed')}. Press stop to give up.`)
        return
      }
      case 'auto_retry_end':
        if (msg.success === false && msg.finalError) this.notice('error', `pi gave up: ${String(msg.finalError)}`)
        return
      case 'extension_error':
        this.notice('error', `A pi extension failed${msg.extensionPath ? ` (${msg.extensionPath})` : ''}: ${String(msg.error ?? 'unknown error')}`)
        return
      case 'extension_ui_request':
        return this.onDialog(msg)
    }
  }

  private onDelta(ev: any) {
    switch (ev?.type) {
      case 'text_start': this.newText = true; return
      case 'thinking_start': this.newThinking = true; return
      case 'text_delta':
        if (ev.delta) this.turnShowedSomething = true
        this.io.emit({ type: 'text', text: ev.delta ?? '', newBlock: this.newText })
        this.newText = false
        return
      case 'thinking_delta':
        if (ev.delta) this.turnShowedSomething = true
        this.io.emit({ type: 'thinking', text: ev.delta ?? '', newBlock: this.newThinking })
        this.newThinking = false
        return
    }
  }

  private onDialog(msg: any) {
    this.turnShowedSomething = true
    const id = String(msg.id)
    if (msg.method === 'select' && Array.isArray(msg.options)) {
      this.dialogs.set(id, 'select')
      this.io.emit({
        type: 'permission',
        requestId: id,
        title: String(msg.title ?? 'Choose an option'),
        options: [
          ...msg.options.map((o: unknown) => ({ id: String(o), label: String(o), kind: 'neutral' as const })),
          { id: '__cancel', label: 'Cancel', kind: 'deny' as const },
        ],
      })
    } else if (msg.method === 'confirm') {
      this.dialogs.set(id, 'confirm')
      this.io.emit({
        type: 'permission',
        requestId: id,
        title: String(msg.title ?? 'Confirm'),
        detail: msg.message ? String(msg.message) : undefined,
        options: [
          { id: 'yes', label: 'Yes', kind: 'allow' },
          { id: 'no', label: 'No', kind: 'deny' },
        ],
      })
    } else if (msg.method === 'input' || msg.method === 'editor') {
      // Free-text dialogs become a question card with only a text answer.
      this.dialogs.set(id, 'input')
      const question = String(msg.title ?? 'Your answer')
      this.inputs.set(id, question)
      this.io.emit({
        type: 'permission',
        requestId: id,
        title: 'pi has a question',
        questions: [{ question, options: [] }],
        options: [{ id: '__cancel', label: 'Cancel', kind: 'deny' }],
      })
    } else if (msg.method === 'notify' && msg.message) {
      this.io.emit({ type: 'notice', level: msg.notifyType === 'error' ? 'error' : 'info', text: String(msg.message) })
    }
  }

  private flushFollowUps() {
    if (!this.followUps.length) return
    const text = this.followUps.splice(0).join('\n\n')
    this.prompt(text)
  }

  private command(cmd: Record<string, unknown>): string {
    const id = `tri-${++this.seq}`
    this.io.write({ id, ...cmd })
    return id
  }
}

const PI_THINKING = ['off', 'minimal', 'low', 'medium', 'high']
/** Only offered when the model maps them to a provider value. */
const PI_THINKING_EXTRA = ['xhigh', 'max']

/**
 * Thinking levels a pi model takes. A model's thinkingLevelMap hides a level
 * with null and opts in to xhigh/max with a string.
 */
export function piThinkingLevels(m: any): string[] | undefined {
  if (!m?.reasoning) return undefined
  const map = m.thinkingLevelMap && typeof m.thinkingLevelMap === 'object' ? m.thinkingLevelMap : {}
  return [
    ...PI_THINKING.filter((l) => map[l] !== null),
    ...PI_THINKING_EXTRA.filter((l) => typeof map[l] === 'string'),
  ]
}

function piModel(m: any): ModelOption {
  return {
    id: `${m.provider}/${m.id}`,
    label: String(m.name || m.id),
    group: String(m.provider),
    contextWindow: typeof m.contextWindow === 'number' ? m.contextWindow : undefined,
    efforts: piThinkingLevels(m),
  }
}
