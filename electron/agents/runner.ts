// Spawns an agent CLI with plain pipes (no terminal) and wires its JSON-lines
// stdout into the agent's adapter.
import { spawn, type ChildProcess } from 'child_process'
import type { AgentId, ChatEvent } from '../../shared/chat'
import { looksLikeAuthError } from '../../shared/chat'
import { buildSandboxEnv, withPathFirst } from '../installer'
import { resolveAgent, type ResolvedAgent } from '../deps'
import { cmdShimArgs, splitLines } from '../agent-args'
import type { AdapterFactory, AgentAdapter } from './adapter'
import { ClaudeAdapter } from './claude'
import { PiAdapter } from './pi'
import { AcpAdapter } from './acp'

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

  constructor(private cfg: RunnerConfig, private onEvent: (ev: ChatEvent) => void) {}

  async start() {
    const resolved = await resolveOrThrow(this.cfg.agent)
    const exe = resolved.exe
    if (this.stopped) return

    const cwd = this.cfg.folder || process.env.USERPROFILE || process.env.HOME || '.'
    const adapter = ADAPTERS[this.cfg.agent](
      { model: this.cfg.model, effort: this.cfg.effort, mode: this.cfg.mode, systemPrompt: this.cfg.systemPrompt, cwd, resume: this.cfg.resume },
      {
        write: (msg) => this.write(msg),
        emit: (ev) => { if (!this.stopped) this.onEvent(ev) },
      },
    )
    const { file, args, verbatim } = spawnCommand(exe, adapter.args())

    const proc = spawn(file, args, {
      cwd,
      env: agentEnv(this.cfg.agent, this.cfg.userData, resolved),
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
