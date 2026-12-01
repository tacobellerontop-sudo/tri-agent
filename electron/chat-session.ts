// One open conversation: its transcript, the agent process behind it, and
// saving to history as it changes.
import { applyEvent, settleTranscript, titleFrom, type ChatEvent, type Conversation } from '../shared/chat'
import { AgentRunner } from './agents/runner'
import type { HistoryStore } from './history'

export class ChatSession {
  private runner: AgentRunner | null = null
  private saveTimer: NodeJS.Timeout | null = null
  private busy = false
  /** Set after the sign-in window opens: the next message restarts the agent so it picks up new credentials. */
  private restartOnNextPrompt = false
  private closed = false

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
    const runner = new AgentRunner(
      {
        agent: this.conv.meta.agent,
        model: this.conv.meta.model,
        folder: this.conv.meta.folder,
        userData: this.userData,
        resume: this.conv.meta.nativeSessionId,
      },
      (ev) => { if (this.runner === runner) this.onEvent(ev) },
    )
    this.runner = runner
    await runner.start()
  }

  async prompt(text: string) {
    if (this.closed) return
    const t = text.trim()
    if (!t) return
    this.onEvent({ type: 'user', text: t })
    if (this.restartOnNextPrompt || !this.runner?.running) {
      this.restartOnNextPrompt = false
      try {
        await this.start()
      } catch (err) {
        this.onEvent({ type: 'notice', level: 'error', text: err instanceof Error ? err.message : String(err) })
        return
      }
    }
    this.runner?.prompt(t)
  }

  interrupt() {
    this.runner?.interrupt()
  }

  answer(requestId: string, optionId: string) {
    this.runner?.answer(requestId, optionId)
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
    } else if (ev.type === 'busy') {
      this.busy = ev.busy
      if (!ev.busy) this.flush()
    } else if (ev.type !== 'exit') {
      const before = this.conv.items
      this.conv.items = applyEvent(before, ev)
      if (ev.type === 'user') {
        if (!before.some((i) => i.kind === 'user')) meta.title = titleFrom(ev.text)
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
