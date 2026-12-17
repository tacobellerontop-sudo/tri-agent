// One open conversation: its transcript, the agent process behind it, and
// saving to history as it changes.
import { STEERING, applyEvent, mergeUsage, settleTranscript, titleFrom, type ChatEvent, type Conversation, type ModelOption, type PermissionModeOption, type UsageInfo } from '../shared/chat'
import { resolveSystemPrompt } from '../shared/prompts'
import { AgentRunner } from './agents/runner'
import { localAccount, type AccountLabel } from './account'
import { buildSandboxEnv } from './installer'
import type { HistoryStore } from './history'

export class ChatSession {
  private runner: AgentRunner | null = null
  private saveTimer: NodeJS.Timeout | null = null
  private busy = false
  /** Set after the sign-in window opens: the next message restarts the agent so it picks up new credentials. */
  private restartOnNextPrompt = false
  private closed = false
  /** Latest model list from the agent, for a view that opens after it arrived. */
  private models: ModelOption[] = []
  private usage: UsageInfo = {}
  private modes: PermissionModeOption[] = []
  private account: AccountLabel = { label: null }
  /** For fresh sessions, prefix the first prompt with session instructions as a cross-agent fallback. */
  private pendingPromptPrefix: string | null = null

  constructor(
    public conv: Conversation,
    private store: HistoryStore,
    private userData: string,
    private send: (ev: ChatEvent) => void,
  ) {
    this.conv.items = settleTranscript(this.conv.items)
  }

  get id() {
    return this.conv.meta.id
  }

  /** Start (or restart) the agent, resuming its own session when we know it. */
  async start() {
    this.runner?.stop()
    const systemPrompt = resolveSystemPrompt(this.conv.meta.promptPreset, this.conv.meta.systemPrompt)
    // Claude gets --append-system-prompt; opencode gets ACP _meta.systemPrompt.
    // For pi (and as a fallback), prepend instructions to the first prompt of a fresh session.
    this.pendingPromptPrefix = systemPrompt && !this.conv.meta.nativeSessionId && (this.conv.meta.agent === 'pi')
      ? `[Session instructions]\n${systemPrompt}\n\n[User message]\n`
      : null
    const runner = new AgentRunner(
      {
        agent: this.conv.meta.agent,
        model: this.conv.meta.model,
        effort: this.conv.meta.effort,
        mode: this.conv.meta.permissionMode,
        systemPrompt: systemPrompt || undefined,
        folder: this.conv.meta.folder,
        userData: this.userData,
        resume: this.conv.meta.nativeSessionId,
      },
      (ev) => { if (this.runner === runner) this.onEvent(ev) },
    )
    this.runner = runner
    this.checkLocalAccount()
    await runner.start()
  }

  async prompt(text: string) {
    if (this.closed) return
    const t = text.trim()
    if (!t) return
    // Sent while the agent works: it goes to the running agent as guidance
    // (or waits for the turn to end, where the agent can't take it mid-turn).
    const steering = this.busy && !!this.runner?.running
    this.onEvent(steering ? { type: 'user', text: t, steer: STEERING[this.conv.meta.agent] } : { type: 'user', text: t })
    this.checkLocalAccount()
    if (!steering && (this.restartOnNextPrompt || !this.runner?.running)) {
      this.restartOnNextPrompt = false
      try {
        await this.start()
      } catch (err) {
        this.onEvent({ type: 'notice', level: 'error', text: err instanceof Error ? err.message : String(err) })
        return
      }
    }
    let toSend = t
    if (this.pendingPromptPrefix) {
      toSend = this.pendingPromptPrefix + t
      this.pendingPromptPrefix = null
    }
    this.runner?.prompt(toSend)
  }

  interrupt() {
    this.runner?.interrupt()
  }

  answer(requestId: string, optionId: string) {
    this.runner?.answer(requestId, optionId)
  }

  /** opencode and pi keep credentials on disk; claude reports its account itself. */
  private checkLocalAccount() {
    const agent = this.conv.meta.agent
    if (agent === 'claude') return
    let home = ''
    try { home = buildSandboxEnv(agent, this.userData).HOME ?? '' } catch { return }
    const acct = localAccount(agent, home)
    if (acct.label !== this.account.label || acct.detail !== this.account.detail) this.onEvent({ type: 'account', ...acct })
  }

  setModel(model: string) {
    this.runner?.setModel(model)
  }

  setEffort(effort: string) {
    this.runner?.setEffort(effort)
  }

  setMode(mode: string) {
    this.runner?.setMode(mode)
  }

  rename(title: string) {
    const t = title.replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!t) return
    this.conv.meta.title = t
    this.conv.meta.customTitle = true
    this.onEvent({ type: 'title', title: t })
    this.flush()
  }

  /** What a freshly mounted view needs that only arrived as events. */
  state() {
    return {
      busy: this.busy,
      models: this.models,
      model: this.conv.meta.model,
      effort: this.conv.meta.effort,
      title: this.conv.meta.title,
      usage: this.usage,
      modes: this.modes,
      account: this.account,
      mode: this.conv.meta.permissionMode,
      promptPreset: this.conv.meta.promptPreset,
      systemPrompt: this.conv.meta.systemPrompt,
    }
  }

  markSignedIn() {
    this.restartOnNextPrompt = true
  }

  /** Record a notice from outside the agent (e.g. the sign-in window opened). */
  notice(level: 'error' | 'info', text: string) {
    this.onEvent({ type: 'notice', level, text })
  }

  isBusy() {
    return this.busy
  }

  close() {
    this.closed = true
    this.runner?.stop()
    this.runner = null
    this.flush()
  }

  private onEvent(ev: ChatEvent) {
    const meta = this.conv.meta
    if (ev.type === 'session') {
      if (meta.nativeSessionId !== ev.sessionId) {
        meta.nativeSessionId = ev.sessionId
        this.scheduleSave()
      }
    } else if (ev.type === 'models') {
      this.models = ev.models
      // The agent may report a concrete model where we only knew "default".
      if (ev.current && meta.model === 'default' && !ev.models.some((m) => m.id === 'default')) meta.model = ev.current
      if (ev.effort && !meta.effort) meta.effort = ev.effort
    } else if (ev.type === 'model') {
      if (ev.model && ev.model !== meta.model) meta.model = ev.model
      if (ev.effort && ev.effort !== meta.effort) meta.effort = ev.effort
      this.scheduleSave()
    } else if (ev.type === 'modes') {
      this.modes = ev.modes
      if (ev.current !== this.conv.meta.permissionMode) { meta.permissionMode = ev.current; this.scheduleSave() }
    } else if (ev.type === 'mode') {
      meta.permissionMode = ev.mode
      this.scheduleSave()
    } else if (ev.type === 'account') {
      this.account = { label: ev.label, detail: ev.detail }
    } else if (ev.type === 'usage') {
      this.usage = mergeUsage(this.usage, ev.usage)
    } else if (ev.type === 'title') {
      // already applied by rename()
    } else if (ev.type === 'busy') {
      this.busy = ev.busy
      if (!ev.busy) this.flush()
    } else if (ev.type !== 'exit') {
      const before = this.conv.items
      this.conv.items = applyEvent(before, ev)
      if (ev.type === 'user') {
        if (!meta.customTitle && !before.some((i) => i.kind === 'user')) {
          meta.title = titleFrom(ev.text)
          this.send({ type: 'title', title: meta.title })
        }
        meta.updatedAt = Date.now()
      }
      this.scheduleSave()
    }
    this.send(ev)
  }

  private scheduleSave() {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => this.flush(), 1500)
  }

  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    // A chat with no messages yet isn't worth a history entry.
    if (!this.conv.items.some((i) => i.kind === 'user')) return
    try { this.store.save(this.conv) } catch {}
  }
}
