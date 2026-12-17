// Claude Code in print mode with stream-json on both stdin and stdout: the same
// protocol the Claude Agent SDK uses. Permission prompts arrive as
// `can_use_tool` control requests because of --permission-prompt-tool stdio.
import { randomUUID } from 'crypto'
import { claudeAccount } from '../account'
import { decodeAnswers, looksLikeAuthError, type ModelOption, type Question, type PermissionModeOption, type UsageInfo, type UsageLimit } from '../../shared/chat'

export const CLAUDE_MODES: PermissionModeOption[] = [
  { id: 'default', label: 'Ask', description: 'Asks before edits, commands and other risky actions.' },
  { id: 'acceptEdits', label: 'Accept edits', description: 'Edits files without asking; still asks before commands.' },
  { id: 'auto', label: 'Auto', description: 'A safety classifier approves routine actions and asks about the rest.' },
  { id: 'plan', label: 'Plan', description: 'Reads and plans only. Nothing is changed until you approve the plan.' },
  { id: 'dontAsk', label: "Don't ask", description: 'Never asks. Anything not already allowed is refused.' },
  { id: 'bypassPermissions', label: 'Bypass', description: 'Runs everything without asking. Only for throwaway folders.', danger: true },
]
import { contentToText, describeInput, type AdapterIO, type AdapterOptions, type AgentAdapter } from './adapter'

interface PendingPermission {
  input: Record<string, unknown>
  suggestions?: unknown[]
  /** An AskUserQuestion card: the question texts it asks. */
  questions?: string[]
}

export class ClaudeAdapter implements AgentAdapter {
  private reqSeq = 0
  /** Assistant message ids whose text already arrived as stream deltas. */
  private streamed = new Set<string>()
  private newText = false
  private newThinking = false
  private pending = new Map<string, PendingPermission>()
  /** Our own control requests waiting for a reply, by request id. */
  private mode = 'default'
  private calls = new Map<string, (res: { ok: boolean; response?: any; error?: string }) => void>()
  /** A turn is running (or a prompt was sent and its turn hasn't ended). */
  private busy = false
  /** Claude is producing output for a turn right now (between its first frame and its result). */
  private inTurn = false
  /** uuids of prompts we sent that no result has reported as answered yet. */
  private unanswered = new Set<string>()
  /** Protocol capabilities the CLI advertised on system/init. */
  private capabilities = new Set<string>()

  constructor(private opts: AdapterOptions, private io: AdapterIO) {}

  args(): string[] {
    const a = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-prompt-tool', 'stdio',
      // Only makes Bypass available to switch to; the mode decides.
      '--allow-dangerously-skip-permissions',
    ]
    if (this.opts.mode && this.opts.mode !== 'default') a.push('--permission-mode', this.opts.mode)
    if (this.opts.model && this.opts.model !== 'default') a.push('--model', this.opts.model)
    if (this.opts.effort) a.push('--effort', this.opts.effort)
    if (this.opts.systemPrompt?.trim()) a.push('--append-system-prompt', this.opts.systemPrompt.trim())
    if (this.opts.resume) a.push('--resume', this.opts.resume)
    return a
  }

  start() {
    this.control({ subtype: 'initialize' }, (res) => {
      if (!res.ok) return
      this.io.emit({ type: 'account', ...claudeAccount(res.response?.account) })
      this.mode = String(res.response?.current_permission_mode || this.opts.mode || 'default')
      this.io.emit({ type: 'modes', modes: CLAUDE_MODES, current: this.mode })
      if (!Array.isArray(res.response?.models)) return
      this.io.emit({
        type: 'models',
        models: res.response.models.map(toModelOption),
        current: this.opts.model || 'default',
        effort: this.opts.effort,
      })
      this.refreshUsage()
    })
  }

  /** Plan limits, session cost and context fill. Asked after start and after each turn. */
  private refreshUsage() {
    this.control({ subtype: 'get_usage', skip_behaviors: true }, (res) => {
      if (res.ok && res.response) this.io.emit({ type: 'usage', usage: claudeUsage(res.response) })
    })
    this.control({ subtype: 'get_context_usage', detail: 'summary' }, (res) => {
      const r = res.response
      if (res.ok && typeof r?.totalTokens === 'number' && typeof r?.maxTokens === 'number') {
        this.io.emit({ type: 'usage', usage: { context: { used: r.totalTokens, max: r.maxTokens } } })
      }
    })
  }

  setModel(model: string) {
    this.control({ subtype: 'set_model', model }, (res) => {
      if (res.ok) this.io.emit({ type: 'model', model })
      else this.io.emit({ type: 'notice', level: 'error', text: `Couldn't switch to ${model}: ${res.error}` })
    })
  }

  setMode(mode: string) {
    this.control({ subtype: 'set_permission_mode', mode }, (res) => {
      if (res.ok) this.noteMode(mode)
      else this.io.emit({ type: 'notice', level: 'error', text: `Couldn't switch to ${mode} mode: ${res.error}` })
    })
  }

  private noteMode(mode: string) {
    if (mode === this.mode) return
    this.mode = mode
    this.io.emit({ type: 'mode', mode })
  }

  setEffort(effort: string) {
    this.control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } }, (res) => {
      if (res.ok) this.io.emit({ type: 'model', effort })
      else this.io.emit({ type: 'notice', level: 'error', text: `Couldn't set effort to ${effort}: ${res.error}` })
    })
  }

  /**
   * Send a prompt. While a turn is running the message goes in with priority
   * "next": Claude reads it at the next tool boundary and folds it into the
   * running turn (or starts a new turn for it if this one ends first), so the
   * person can steer without stopping the agent.
   */
  prompt(text: string) {
    // Typing instead of answering an open question: close the card so Claude
    // carries on and reads the message as the reply.
    for (const [id, p] of [...this.pending]) if (p.questions) this.repliedInChat(id, p)
    const uuid = randomUUID()
    const steering = this.busy
    this.unanswered.add(uuid)
    this.setBusy(true)
    this.io.write({
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      uuid,
      ...(steering ? { priority: 'next' } : {}),
    })
  }

  interrupt() {
    for (const id of [...this.pending.keys()]) this.answer(id, 'deny')
    this.control({ subtype: 'interrupt' })
    // Between turns there's nothing for the interrupt to end: don't keep
    // waiting for answers to prompts Claude may never get to.
    if (!this.inTurn) {
      this.unanswered.clear()
      this.setBusy(false)
    }
  }

  private repliedInChat(requestId: string, p: PendingPermission) {
    this.pending.delete(requestId)
    const response = this.capabilities.has('ask_user_question_unanswered_v1')
      ? {
          behavior: 'allow',
          updatedInput: {
            ...p.input,
            answers: {},
            annotations: Object.fromEntries(p.questions!.map((q) => [q, { unanswered: 'replied_in_chat' }])),
          },
        }
      : { behavior: 'deny', message: "The user didn't pick an answer and replied in chat instead. Their next message is the reply." }
    this.io.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
    this.io.emit({ type: 'permission-resolved', requestId, choice: 'Replied in chat' })
  }

  private setBusy(busy: boolean) {
    if (busy === this.busy) return
    this.busy = busy
    this.io.emit({ type: 'busy', busy })
  }

  /** Any frame of a turn: a turn that starts for a queued message is busy again. */
  private noteTurn() {
    this.inTurn = true
    this.setBusy(true)
  }

  answer(requestId: string, optionId: string) {
    const p = this.pending.get(requestId)
    if (!p) return
    this.pending.delete(requestId)
    let response: Record<string, unknown>
    let label: string
    const answers = decodeAnswers(optionId)
    if (answers) {
      // AskUserQuestion: the answers go back in the tool's input, keyed by question text.
      response = { behavior: 'allow', updatedInput: { ...p.input, answers } }
      label = Object.values(answers).join(' · ') || 'Answered'
    } else if (optionId.startsWith('plan:')) {
      // Approving a plan: leave plan mode for the mode picked on the card.
      const mode = optionId.slice(5)
      response = { behavior: 'allow', updatedInput: p.input, updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }] }
      label = `Plan approved · ${CLAUDE_MODES.find((m) => m.id === mode)?.label ?? mode}`
      this.noteMode(mode)
    } else if (optionId === 'allow' || optionId === 'always') {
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
        if (msg.subtype === 'init' && Array.isArray(msg.capabilities)) this.capabilities = new Set(msg.capabilities.map(String))
        // Claude can change mode itself (e.g. leaving plan mode).
        if (typeof msg.permissionMode === 'string') this.noteMode(msg.permissionMode)
        return
      case 'stream_event':
        this.noteTurn()
        if (msg.parent_tool_use_id) return // a subagent's inner stream
        return this.onStreamEvent(msg.event)
      case 'assistant':
        this.noteTurn()
        if (msg.parent_tool_use_id) return
        return this.onAssistant(msg.message)
      case 'user':
        this.noteTurn()
        if (msg.parent_tool_use_id) return
        return this.onUser(msg.message)
      case 'rate_limit_event':
        return this.onRateLimit(msg.rate_limit_info)
      case 'result': {
        this.inTurn = false
        // The result lists the prompts this turn answered, including ones
        // folded in mid-turn. Older CLIs don't say: assume it answered all.
        const answered: unknown = Array.isArray(msg.user_message_uuids) ? msg.user_message_uuids
          : typeof msg.user_message_uuid === 'string' ? [msg.user_message_uuid] : null
        if (Array.isArray(answered)) for (const id of answered) this.unanswered.delete(String(id))
        else this.unanswered.clear()
        // A message sent too late to fold in gets a turn of its own next.
        if (this.unanswered.size === 0) this.setBusy(false)
        this.refreshUsage()
        if (typeof msg.subtype === 'string' && msg.subtype.startsWith('error')) {
          const text = Array.isArray(msg.errors) && msg.errors.length ? msg.errors.join('\n') : `Claude stopped (${msg.subtype})`
          this.io.emit({ type: 'notice', level: 'error', text, auth: looksLikeAuthError(text) })
        }
        return
      }
      case 'control_request':
        return this.onControlRequest(msg)
      case 'control_response': {
        const r = msg.response ?? {}
        const done = this.calls.get(r.request_id)
        if (!done) return
        this.calls.delete(r.request_id)
        done(r.subtype === 'success' ? { ok: true, response: r.response } : { ok: false, error: String(r.error ?? 'error') })
        return
      }
      case 'control_cancel_request':
        if (this.pending.delete(msg.request_id)) {
          this.io.emit({ type: 'permission-resolved', requestId: msg.request_id, choice: 'cancelled' })
        }
        return
    }
  }

  private onRateLimit(info: any) {
    if (!info) return
    const usage: UsageInfo = {}
    if (info.rateLimitType && typeof info.utilization === 'number') {
      usage.limits = [{
        id: info.rateLimitType,
        label: LIMIT_LABELS[info.rateLimitType] ?? info.rateLimitType,
        // The event reports a 0-1 fraction; get_usage reports percent.
        percent: Math.round((info.utilization <= 1 ? info.utilization * 100 : info.utilization)),
        resetsAt: typeof info.resetsAt === 'number' ? new Date(info.resetsAt * 1000).toISOString() : undefined,
      }]
    }
    if (info.status === 'rejected') {
      const when = typeof info.resetsAt === 'number' ? ` until ${new Date(info.resetsAt * 1000).toLocaleString()}` : ''
      usage.warning = info.errorCode === 'credits_required'
        ? 'Out of usage credits for this model.'
        : `Usage limit reached${when}.`
    } else if (info.status === 'allowed_warning') {
      usage.warning = `Close to the ${LIMIT_LABELS[info.rateLimitType] ?? 'usage'} limit.`
    } else {
      usage.warning = null
    }
    this.io.emit({ type: 'usage', usage })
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
      if (req.tool_name === 'ExitPlanMode') {
        this.io.emit({
          type: 'permission',
          requestId: msg.request_id,
          title: 'Ready to start on this plan?',
          detail: typeof input.plan === 'string' ? input.plan : describeInput(input),
          markdown: typeof input.plan === 'string',
          options: [
            { id: 'plan:acceptEdits', label: 'Start, accept edits', kind: 'allow' },
            { id: 'plan:default', label: 'Start, ask first', kind: 'allow-always' },
            { id: 'deny', label: 'Keep planning', kind: 'deny' },
          ],
        })
        return
      }
      if (req.tool_name === 'AskUserQuestion') {
        const questions = parseQuestions(input.questions)
        if (questions.length) {
          this.pending.set(msg.request_id, { input, suggestions, questions: questions.map((q) => q.question) })
          this.io.emit({
            type: 'permission',
            requestId: msg.request_id,
            title: questions.length > 1 ? 'Claude has some questions' : 'Claude has a question',
            questions,
            options: [{ id: 'deny', label: 'Skip', kind: 'deny' }],
          })
          return
        }
      }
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

  private control(request: Record<string, unknown>, onReply?: (res: { ok: boolean; response?: any; error?: string }) => void) {
    const id = `tri-${++this.reqSeq}`
    if (onReply) this.calls.set(id, onReply)
    this.io.write({ type: 'control_request', request_id: id, request })
  }
}

function toModelOption(m: any): ModelOption {
  const id = String(m.value)
  return {
    id,
    label: String(m.displayName || id),
    // Aliases like "opus" track the newest model; full ids pin a version.
    group: id.startsWith('claude-') ? 'Specific versions' : 'Latest',
    description: m.description ? String(m.description) : undefined,
    efforts: Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.map(String) : undefined,
  }
}

/** AskUserQuestion's input.questions, keeping only well-formed entries. */
export function parseQuestions(raw: unknown): Question[] {
  if (!Array.isArray(raw)) return []
  const out: Question[] = []
  for (const q of raw) {
    if (!q || typeof q !== 'object' || typeof q.question !== 'string' || !q.question) continue
    const options = (Array.isArray(q.options) ? q.options : [])
      .filter((o: any) => o && typeof o.label === 'string' && o.label)
      .map((o: any) => ({ label: o.label, ...(typeof o.description === 'string' && o.description ? { description: o.description } : {}) }))
    out.push({
      question: q.question,
      ...(typeof q.header === 'string' && q.header ? { header: q.header } : {}),
      options,
      ...(q.multiSelect ? { multiSelect: true } : {}),
    })
  }
  return out
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
}

const LIMIT_LABELS: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'Weekly limit',
  seven_day_opus: 'Weekly · Opus',
  seven_day_sonnet: 'Weekly · Sonnet',
  seven_day_oauth_apps: 'Weekly · apps',
  overage: 'Extra usage',
}

function claudeUsage(r: any): UsageInfo {
  const usage: UsageInfo = {
    plan: r.subscription_type ?? null,
    costUsd: typeof r.session?.total_cost_usd === 'number' ? r.session.total_cost_usd : undefined,
  }
  const rl = r.rate_limits
  if (rl && typeof rl === 'object') {
    const limits: UsageLimit[] = []
    for (const [id, w] of Object.entries<any>(rl)) {
      if (!w || typeof w !== 'object' || Array.isArray(w) || !('utilization' in w)) continue
      limits.push({ id, label: LIMIT_LABELS[id] ?? id, percent: w.utilization, resetsAt: w.resets_at })
    }
    for (const w of Array.isArray(rl.model_scoped) ? rl.model_scoped : []) {
      limits.push({ id: `model:${w.display_name}`, label: `Weekly · ${w.display_name}`, percent: w.utilization, resetsAt: w.resets_at })
    }
    if (rl.extra_usage?.is_enabled) {
      limits.push({ id: 'extra_usage', label: 'Extra usage this month', percent: rl.extra_usage.utilization ?? null })
    }
    usage.limits = limits
  }
  return usage
}
