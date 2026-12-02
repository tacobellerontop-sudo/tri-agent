import { spawn, ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { AGENT_PACKAGES, type AgentId } from './packages'
import {
  agentStatus,
  appNpmCache,
  appNpmPrefix,
  depsDir,
  ensureNode,
  npmCliFor,
  report,
} from './deps'

export { AGENT_PACKAGES, type AgentId }
export { npmGlobalBinDir, pickWindowsExecutable } from './deps'

const isWindows = process.platform === 'win32'

// ── Detection ────────────────────────────────────────

/** Is the agent usable with the user's current source choice? */
export async function checkInstalled(agentId: AgentId): Promise<boolean> {
  return (await agentStatus(agentId)).active !== null
}

export async function checkAllInstalled(): Promise<Record<AgentId, boolean>> {
  const r = await report()
  return Object.fromEntries(Object.entries(r.agents).map(([id, st]) => [id, st.active !== null])) as Record<AgentId, boolean>
}

// ── Installation ─────────────────────────────────────

/**
 * npm command line that installs `pkg` into tri-agent's own folder: a global
 * install with a private prefix and cache, so nothing lands in the user's
 * global npm folder, npm cache or PATH.
 */
export function npmInstallArgs(pkg: string, dir: string): string[] {
  return [
    'install', '--global',
    '--prefix', appNpmPrefix(dir),
    '--cache', appNpmCache(dir),
    '--no-fund', '--no-audit',
    pkg,
  ]
}

let activeInstall: ChildProcess | null = null
let activeAbort: AbortController | null = null

/**
 * Install a private copy of an agent into tri-agent's folder. Uses the Node.js
 * the user picked (or the system's), downloading a private Node.js first when
 * there's none to use.
 */
export function installAgent(
  agentId: AgentId,
  onData: (chunk: string) => void,
  onDone: (success: boolean, err?: string) => void,
): () => void {
  const { pkg } = AGENT_PACKAGES[agentId]
  const abort = new AbortController()
  activeAbort = abort
  let finished = false
  const done = (ok: boolean, err?: string) => {
    if (finished) return
    finished = true
    if (activeAbort === abort) activeAbort = null
    activeInstall = null
    onDone(ok, err)
  }

  void (async () => {
    let node: string
    try {
      node = await ensureNode(onData, abort.signal)
    } catch (err) {
      return done(false, abort.signal.aborted ? 'cancelled' : err instanceof Error ? err.message : String(err))
    }
    if (abort.signal.aborted) return done(false, 'cancelled')

    const dir = depsDir()
    fs.mkdirSync(dir, { recursive: true })
    onData(`installing ${pkg} into ${appNpmPrefix(dir)}\n`)

    // Run npm through the chosen node directly, so the install doesn't depend
    // on which npm (if any) is first on PATH. npm-cli.js ships beside node in
    // both the official installer and the zip.
    const npmCli = npmCliFor(node)
    const nodeDir = path.dirname(node)
    const env = withPathFirst({ ...process.env, npm_config_update_notifier: 'false' }, [nodeDir])
    const args = npmInstallArgs(pkg, dir)
    const proc = fs.existsSync(npmCli)
      ? spawn(node, [npmCli, ...args], { stdio: 'pipe', env, windowsHide: true })
      // Some Node setups (e.g. Volta shims) keep npm elsewhere. Since Node
      // 20.12.2 (CVE-2024-27980) a .cmd needs shell: true; the args are our
      // own constants and paths under the app's folder.
      : spawn(isWindows ? 'npm.cmd' : 'npm', args.map((a) => (isWindows && /\s/.test(a) ? `"${a}"` : a)), {
          stdio: 'pipe', env, shell: isWindows, windowsHide: true,
        })
    activeInstall = proc

    proc.stdout?.on('data', (d: Buffer) => onData(d.toString()))
    proc.stderr?.on('data', (d: Buffer) => onData(d.toString()))
    proc.on('error', (err) => done(false, err.message))
    proc.on('close', (code) => done(code === 0, code !== 0 ? (abort.signal.aborted ? 'cancelled' : `exited with code ${code}`) : undefined))
  })()

  return cancelInstall
}

export function cancelInstall() {
  activeAbort?.abort()
  const proc = activeInstall
  activeInstall = null
  if (!proc?.pid) return
  if (isWindows) {
    spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {})
  } else {
    try { proc.kill() } catch {}
  }
}

/** Copy of env with `dirs` put first on PATH (whatever case the PATH key has). */
export function withPathFirst(env: NodeJS.ProcessEnv, dirs: string[]): NodeJS.ProcessEnv {
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  const out = { ...env }
  out[pathKey] = [...new Set(dirs), env[pathKey]].filter(Boolean).join(path.delimiter)
  return out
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
