import { execFile, spawn, ChildProcess } from 'child_process'
import { promisify } from 'util'
import * as fs from 'fs'
import * as path from 'path'

const execFileAsync = promisify(execFile)
const isWindows = process.platform === 'win32'
const npm = isWindows ? 'npm.cmd' : 'npm'

// `pkg` is what we `npm install -g`; `cmd` is the binary that package puts on PATH.
// The two must agree, otherwise install "succeeds" but detection never sees it.
export const AGENT_PACKAGES = {
  claude:   { pkg: '@anthropic-ai/claude-code',     cmd: 'claude'   },
  opencode: { pkg: 'opencode-ai',                   cmd: 'opencode' },
  pi:       { pkg: '@mariozechner/pi-coding-agent', cmd: 'pi'       },
} as const

export type AgentId = keyof typeof AGENT_PACKAGES

// ── Detection ────────────────────────────────────────

export async function checkInstalled(agentId: AgentId): Promise<boolean> {
  const { cmd } = AGENT_PACKAGES[agentId]
  const which = isWindows ? 'where' : 'which'
  try {
    await execFileAsync(which, [cmd])
    return true
  } catch {
    // Also check cmd variant on Windows
    if (isWindows) {
      try {
        await execFileAsync('where', [`${cmd}.cmd`])
        return true
      } catch {}
    }
    return false
  }
}

export async function checkAllInstalled(): Promise<Record<AgentId, boolean>> {
  const [claude, opencode, pi] = await Promise.all([
    checkInstalled('claude'),
    checkInstalled('opencode'),
    checkInstalled('pi'),
  ])
  return { claude, opencode, pi }
}

// ── Installation ─────────────────────────────────────

let activeInstall: ChildProcess | null = null

export function installAgent(
  agentId: AgentId,
  onData: (chunk: string) => void,
  onDone: (success: boolean, err?: string) => void,
): () => void {
  const { pkg } = AGENT_PACKAGES[agentId]

  // Since Node 20.12.2 / 18.20.2 (CVE-2024-27980), spawning a .cmd/.bat file on
  // Windows without a shell throws EINVAL, so npm.cmd needs shell: true there.
  // The arguments are fixed constants from AGENT_PACKAGES, so this is safe.
  activeInstall = spawn(npm, ['install', '--global', pkg], {
    stdio: 'pipe',
    shell: isWindows,
  })

  activeInstall.stdout?.on('data', (d: Buffer) => onData(d.toString()))
  activeInstall.stderr?.on('data', (d: Buffer) => onData(d.toString()))

  activeInstall.on('error', (err) => {
    onDone(false, err.message)
    activeInstall = null
  })

  activeInstall.on('close', (code) => {
    onDone(code === 0, code !== 0 ? `exited with code ${code}` : undefined)
    activeInstall = null
  })

  return () => {
    try { activeInstall?.kill() } catch {}
    activeInstall = null
  }
}

export function cancelInstall() {
  try { activeInstall?.kill() } catch {}
  activeInstall = null
}

// ── Sandbox ──────────────────────────────────────────

export function buildSandboxEnv(
  agentId: AgentId,
  userData: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  if (!(agentId in AGENT_PACKAGES)) throw new Error(`unknown agent: ${agentId}`)
  const realHome = baseEnv.USERPROFILE || baseEnv.HOME || ''
  const sandboxDir = path.join(userData, 'sandbox', agentId)

  fs.mkdirSync(sandboxDir, { recursive: true })

  // Copy .gitconfig so git still works inside the agent session
  const realGitConfig = path.join(realHome, '.gitconfig')
  const sandboxGitConfig = path.join(sandboxDir, '.gitconfig')
  if (realHome && fs.existsSync(realGitConfig) && !fs.existsSync(sandboxGitConfig)) {
    try { fs.copyFileSync(realGitConfig, sandboxGitConfig) } catch {}
  }

  // Keep a symlink/copy of .ssh so git SSH still resolves keys
  const realSsh = path.join(realHome, '.ssh')
  const sandboxSsh = path.join(sandboxDir, '.ssh')
  if (realHome && fs.existsSync(realSsh) && !fs.existsSync(sandboxSsh)) {
    try {
      // junction = no admin needed on Windows; the type argument is ignored elsewhere
      fs.symlinkSync(realSsh, sandboxSsh, isWindows ? 'junction' : 'dir')
    } catch {
      // If symlink fails (permissions), leave it — git will fall back to SSH agent
    }
  }

  return {
    ...baseEnv,
    // Redirect home — agents write .claude/.opencode/.pi etc here instead of real home
    HOME:        sandboxDir,
    USERPROFILE: sandboxDir,
    // Keep APPDATA/LOCALAPPDATA so npm, nvm, global tools still resolve correctly
    // Keep PATH so the agent can find git, node, etc.
    // Stamp the sandbox path so agents that support it can use it directly
    TRIAGENT_SANDBOX: sandboxDir,
  }
}
