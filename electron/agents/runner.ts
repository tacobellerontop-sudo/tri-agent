// Spawns an agent CLI with plain pipes (no terminal) and wires its JSON-lines
// stdout into the agent's adapter.
import { spawn, type ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { randomBytes } from 'crypto'
import type { AgentId, ChatEvent } from '../../shared/chat'
import { looksLikeAuthError } from '../../shared/chat'
import { buildSandboxEnv, withPathFirst } from '../installer'
import { resolveAgent, type ResolvedAgent } from '../deps'
import { cmdShimArgs, splitLines } from '../agent-args'
import type { AdapterFactory, AgentAdapter } from './adapter'
import { ClaudeAdapter } from './claude'
import { PiAdapter } from './pi'
import { AcpAdapter } from './acp'
import { followEvents, freePort, serverPassword } from './opencode-events'

const isWindows = process.platform === 'win32'

const ADAPTERS: Record<AgentId, AdapterFactory> = {
  claude:   (o, io) => new ClaudeAdapter(o, io),
  opencode: (o, io) => new AcpAdapter(o, io),
  pi:       (o, io) => new PiAdapter(o, io),
}

export interface RunnerConfig {
  agent: AgentId
  model: string
  effort?: string
  mode?: string
  systemPrompt?: string
  folder: string
  userData: string
  resume?: string
}

/** How to start an executable with pipes: .cmd/.bat shims need cmd.exe on Windows. */
export function spawnCommand(exe: string, args: string[]): { file: string; args: string[]; verbatim: boolean } {
  if (isWindows && /\.(cmd|bat)$/i.test(exe)) {
    return { file: process.env.ComSpec || 'cmd.exe', args: cmdShimArgs(exe, args), verbatim: true }
  }
  return { file: exe, args, verbatim: false }
}

/** Env for an agent: its own sandboxed home, its install dir and the chosen tools first on PATH. */
export function agentEnv(agent: AgentId, userData: string, resolved: Pick<ResolvedAgent, 'pathDirs' | 'env'>): NodeJS.ProcessEnv {
  return withPathFirst({ ...buildSandboxEnv(agent, userData), ...resolved.env }, resolved.pathDirs)
}

/** How long a busy agent may stay silent before the chat says so. */
export const QUIET_MS = 120_000

/**
 * Watches a running agent for long silences mid-turn. A model call that
 * hangs, or a provider that keeps failing where the agent doesn't report
 * retries, otherwise looks like a chat that is typing forever.
 */
export class QuietWatch {
  private busy = false
  private waitingOnUser = new Set<string>()
  private last = Date.now()
  private warned = false

  constructor(private agent: string, private notify: (text: string) => void, private quietMs = QUIET_MS, private now = () => Date.now()) {}

  /** Every event the agent emits passes through here. */
  seen(ev: ChatEvent) {
    if (ev.type === 'busy') {
      this.busy = ev.busy
      if (!ev.busy) this.waitingOnUser.clear()
    } else if (ev.type === 'permission') {
      this.waitingOnUser.add(ev.requestId)
    } else if (ev.type === 'permission-resolved') {
      this.waitingOnUser.delete(ev.requestId)
    }
    if (ev.type !== 'usage') this.activity()
  }

  /** Something arrived from the agent (any protocol line). */
  activity() {
    this.last = this.now()
    this.warned = false
  }

  /** Called on a timer. */
  check() {
    if (!this.busy || this.warned || this.waitingOnUser.size) return
    const quiet = this.now() - this.last
    if (quiet < this.quietMs) return
    this.warned = true
    const mins = Math.round(quiet / 60_000)
    this.notify(
      `${this.agent} hasn't sent anything for ${mins >= 2 ? `${mins} minutes` : `${Math.round(quiet / 1000)} seconds`}. ` +
      'The model call may be stuck, or the provider may be failing. Press stop to give up, or keep waiting.',
    )
  }
}

// Extra env per agent (saved API keys and endpoints). Set by main, so this
// module stays free of Electron imports.
let agentEnvHook: (agent: AgentId, home: string) => Record<string, string> = () => ({})
export function setAgentEnvHook(fn: (agent: AgentId, home: string) => Record<string, string>) {
  agentEnvHook = fn
}

export async function resolveOrThrow(agent: AgentId): Promise<ResolvedAgent> {
  const resolved = await resolveAgent(agent)
  if (!resolved) throw new Error(`${agent} isn't installed (or the copy you picked in the launcher is missing)`)
  return resolved
}

export class AgentRunner {
  private proc: ChildProcess | null = null
  private adapter: AgentAdapter | null = null
  private stopped = false
  private stderrTail: string[] = []
  private sawOutput = false
  private stopEvents: (() => void) | null = null
  private quiet: QuietWatch | null = null
  private quietTimer: NodeJS.Timeout | null = null
  private promptFile: string | null = null

  constructor(private cfg: RunnerConfig, private onEvent: (ev: ChatEvent) => void) {}

  async start() {
    const resolved = await resolveOrThrow(this.cfg.agent)
    const exe = resolved.exe
    if (this.stopped) return

    const cwd = this.cfg.folder || process.env.USERPROFILE || process.env.HOME || '.'
    const env = agentEnv(this.cfg.agent, this.cfg.userData, resolved)
    try { Object.assign(env, agentEnvHook(this.cfg.agent, env.HOME ?? '')) } catch {}

    // opencode: a port and password for the server it runs beside ACP.
    let serverPort: number | undefined
    let serverPass: string | undefined
    if (this.cfg.agent === 'opencode') {
      try {
        serverPort = await freePort()
        serverPass = serverPassword()
        env.OPENCODE_SERVER_PASSWORD = serverPass
      } catch {
        serverPort = undefined // ACP alone still works
      }
    }
    // pi: session instructions in a file, passed by path.
    const systemPromptFile = this.cfg.agent === 'pi' && this.cfg.systemPrompt?.trim()
      ? this.writePromptFile(this.cfg.systemPrompt.trim())
      : undefined
    if (this.stopped) return this.cleanup()

    const quiet = new QuietWatch(this.cfg.agent, (text) => this.onEvent({ type: 'notice', level: 'info', text }))
    this.quiet = quiet
    const adapter = ADAPTERS[this.cfg.agent](
      {
        model: this.cfg.model, effort: this.cfg.effort, mode: this.cfg.mode, systemPrompt: this.cfg.systemPrompt,
        systemPromptFile, serverPort, serverPassword: serverPass, cwd, resume: this.cfg.resume,
      },
      {
        write: (msg) => this.write(msg),
        emit: (ev) => {
          if (this.stopped) return
          quiet.seen(ev)
          this.onEvent(ev)
        },
      },
    )
    const { file, args, verbatim } = spawnCommand(exe, adapter.args())

    const proc = spawn(file, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
    })
    this.proc = proc
    this.adapter = adapter

    let buf = ''
    proc.stdout!.setEncoding('utf8')
    proc.stdout!.on('data', (chunk: string) => {
      const { lines, rest } = splitLines(buf + chunk)
      buf = rest
      for (const line of lines) this.onLine(line)
    })
    proc.stderr!.setEncoding('utf8')
    proc.stderr!.on('data', (chunk: string) => {
      this.stderrTail.push(...chunk.split(/\r?\n/).filter(Boolean))
      if (this.stderrTail.length > 30) this.stderrTail.splice(0, this.stderrTail.length - 30)
    })
    proc.stdin!.on('error', () => {}) // EPIPE after the agent exits; the exit handler reports it

    await new Promise<void>((resolve, reject) => {
      proc.once('spawn', () => resolve())
      proc.once('error', (err) => reject(err))
    })

    proc.on('exit', (code) => {
      this.proc = null
      this.cleanup()
      if (this.stopped) return
      if (code !== 0 && this.stderrTail.length) {
        const text = this.stderrTail.slice(-12).join('\n')
        this.onEvent({ type: 'notice', level: 'error', text, auth: looksLikeAuthError(text) })
      } else if (!this.sawOutput) {
        this.onEvent({ type: 'notice', level: 'error', text: `${this.cfg.agent} exited before saying anything (code ${code}).` })
      } else {
        // It quit on its own after starting, with nothing on stderr. Say so,
        // or a turn it was running just ends with no reply and no error.
        this.onEvent({ type: 'notice', level: code === 0 ? 'info' : 'error', text: `${this.cfg.agent} stopped unexpectedly (code ${code}). Send a message to start it again.` })
      }
      this.onEvent({ type: 'busy', busy: false })
      this.onEvent({ type: 'exit', code })
    })

    adapter.start()
    if (serverPort && serverPass && adapter.serverEvent) {
      this.stopEvents = followEvents(serverPort, serverPass, (ev) => {
        if (!this.stopped) adapter.serverEvent!(ev)
      })
    }
    this.quietTimer = setInterval(() => quiet.check(), 10_000)
    this.quietTimer.unref?.()
  }

  /** Write session instructions to a private file; removed when the agent stops. */
  private writePromptFile(text: string): string | undefined {
    try {
      const dir = path.join(this.cfg.userData, 'sandbox', this.cfg.agent, '.tri-agent')
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, `instructions-${randomBytes(6).toString('hex')}.md`)
      fs.writeFileSync(file, text, 'utf8')
      this.promptFile = file
      return file
    } catch {
      return undefined
    }
  }

  private cleanup() {
    this.stopEvents?.()
    this.stopEvents = null
    if (this.quietTimer) clearInterval(this.quietTimer)
    this.quietTimer = null
    if (this.promptFile) {
      try { fs.rmSync(this.promptFile, { force: true }) } catch {}
      this.promptFile = null
    }
  }

  get running() {
    return this.proc !== null
  }

  prompt(text: string) {
    this.adapter?.prompt(text)
  }

  interrupt() {
    this.adapter?.interrupt()
  }

  answer(requestId: string, optionId: string) {
    this.adapter?.answer(requestId, optionId)
  }

  setModel(model: string) {
    this.adapter?.setModel(model)
  }

  setEffort(effort: string) {
    this.adapter?.setEffort(effort)
  }

  setMode(mode: string) {
    this.adapter?.setMode(mode)
  }

  stop() {
    this.stopped = true
    this.cleanup()
    const proc = this.proc
    this.proc = null
    if (!proc?.pid) return
    if (isWindows) {
      // A .cmd shim's cmd.exe has the real agent as a child: kill the tree.
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {})
    } else {
      try { proc.kill() } catch {}
    }
  }

  private onLine(line: string) {
    if (!line.trim() || !this.adapter) return
    let msg: unknown
    try {
      msg = JSON.parse(line)
    } catch {
      return // banners and log lines that aren't protocol messages
    }
    this.sawOutput = true
    this.quiet?.activity()
    try {
      this.adapter.handle(msg)
    } catch (err) {
      this.onEvent({ type: 'notice', level: 'error', text: `Couldn't read a message from ${this.cfg.agent}: ${err}` })
    }
  }

  private write(msg: unknown) {
    const stdin = this.proc?.stdin
    if (!stdin || stdin.destroyed) return
    stdin.write(JSON.stringify(msg) + '\n')
  }
}
