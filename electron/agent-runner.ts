import { BrowserWindow } from 'electron'
import * as pty from 'node-pty'
import { platform } from 'os'
import { buildSandboxEnv } from './installer'

const isWindows = platform() === 'win32'

const COMMANDS: Record<string, string> = {
  claude:    isWindows ? 'claude.cmd'    : 'claude',
  pi:        isWindows ? 'pi.cmd'        : 'pi',
  opencode:  isWindows ? 'opencode.cmd'  : 'opencode',
}

const MODEL_ARGS: Record<string, (m: string) => string[]> = {
  claude:   (m) => (m && m !== 'default' ? ['--model', m] : []),
  pi:       (m) => (m && m !== 'default' ? ['--model', m] : []),
  opencode: (m) => (m && m !== 'default' ? ['--model', m] : []),
}

export interface AgentConfig {
  agent: string
  model: string
  folder: string
  userData: string   // app.getPath('userData') passed from main
  args?: string[]
}

export class AgentRunner {
  private proc: pty.IPty | null = null

  constructor(private win: BrowserWindow, private cfg: AgentConfig) {}

  start() {
    const cmd = COMMANDS[this.cfg.agent]
    if (!cmd) throw new Error(`unknown agent: ${this.cfg.agent}`)

    const args = [
      ...(MODEL_ARGS[this.cfg.agent]?.(this.cfg.model) ?? []),
      ...(this.cfg.args ?? []),
    ]

    const cwd = this.cfg.folder
      || process.env.USERPROFILE
      || process.env.HOME
      || '.'

    // Build a sandboxed env — agent config/data goes to userData/sandbox/<agent>/
    // instead of C:\Users\User\.<agentname>
    const sandboxEnv = buildSandboxEnv(this.cfg.agent as any, this.cfg.userData)

    this.proc = pty.spawn(cmd, args, {
      name: 'xterm-256color',
      cols: 120,
      rows: 36,
      cwd,
      env: sandboxEnv,
    })

    this.proc.onData((data) => {
      this.win.webContents.send('pty-data', data)
    })

    this.proc.onExit(({ exitCode }) => {
      this.win.webContents.send('pty-exit', exitCode)
      this.proc = null
    })
  }

  write(data: string) {
    this.proc?.write(data)
  }

  resize(cols: number, rows: number) {
    this.proc?.resize(cols, rows)
  }

  kill() {
    try { this.proc?.kill() } catch {}
    this.proc = null
  }
}
