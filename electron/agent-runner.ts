import type { BrowserWindow } from 'electron'
import * as pty from 'node-pty'
import * as path from 'path'
import { buildSandboxEnv, resolveCommand } from './installer'
import { buildArgs, isAgentId, spawnTarget } from './agent-args'

export { isAgentId }

export interface AgentConfig {
  agent: string
  model: string
  folder: string
  userData: string   // app.getPath('userData') passed from main
  args?: string[]
  cols?: number
  rows?: number
}

export class AgentRunner {
  private proc: pty.IPty | null = null
  private killed = false
  // Output produced before the renderer's terminal is listening. Without this
  // the agent's first screen (banner, trust prompt...) can be lost, because the
  // process starts before the Chat component has mounted.
  private pending: string[] | null = []

  constructor(private win: BrowserWindow, private cfg: AgentConfig) {}

  async start() {
    if (!isAgentId(this.cfg.agent)) throw new Error(`unknown agent: ${this.cfg.agent}`)

    // Spawn by absolute path: ConPTY's own PATH lookup doesn't apply PATHEXT
    // and only sees this process's PATH, which fails with "File not found".
    const exe = await resolveCommand(this.cfg.agent)
    if (!exe) throw new Error(`${this.cfg.agent} isn't installed or isn't on PATH`)
    if (this.killed) return
    const { file, args } = spawnTarget(exe, buildArgs(this.cfg.model, this.cfg.args))

    const cwd = this.cfg.folder
      || process.env.USERPROFILE
      || process.env.HOME
      || '.'

    // Build a sandboxed env: agent config/data goes to userData/sandbox/<agent>/
    // instead of the real home directory.
    const sandboxEnv = buildSandboxEnv(this.cfg.agent, this.cfg.userData)
    // Make sure the agent's own directory is on PATH for anything it spawns.
    const pathKey = Object.keys(sandboxEnv).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
    sandboxEnv[pathKey] = [path.dirname(exe), sandboxEnv[pathKey]].filter(Boolean).join(path.delimiter)

    this.proc = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: this.cfg.cols ?? 120,
      rows: this.cfg.rows ?? 36,
      cwd,
      env: sandboxEnv as Record<string, string>,
    })

    this.proc.onData((data) => {
      if (this.killed) return
      if (this.pending) this.pending.push(data)
      else this.send('pty-data', data)
    })

    this.proc.onExit(({ exitCode }) => {
      // A runner we killed on purpose (relaunch / back to launcher) must not
      // report "exited" into the next session's terminal.
      if (!this.killed) {
        this.flush()
        this.send('pty-exit', exitCode)
      }
      this.proc = null
    })
  }

  /** Called once the renderer is subscribed; replays anything buffered so far. */
  attach() {
    this.flush()
  }

  write(data: string) {
    this.proc?.write(data)
  }

  resize(cols: number, rows: number) {
    if (cols > 0 && rows > 0) this.proc?.resize(cols, rows)
  }

  kill() {
    this.killed = true
    try { this.proc?.kill() } catch {}
    this.proc = null
  }

  private flush() {
    const buf = this.pending
    this.pending = null
    if (buf?.length) this.send('pty-data', buf.join(''))
  }

  private send(channel: string, payload: unknown) {
    if (!this.win.isDestroyed()) this.win.webContents.send(channel, payload)
  }
}
