import * as fs from 'fs'
import * as path from 'path'
import { AGENT_PACKAGES, type AgentId } from './packages'
import {
  agentStatus,
  appNpmCache,
  appNpmPrefix,
  depsDir,
  ensureNode,
  installTool,
  invalidate,
  npmCliFor,
  report,
  toolEnv,
  toolStatuses,
  type ToolId,
} from './deps'
import { runLogged, type InstallCtx } from './fetcher'
import { isWindows } from './probe'

export { AGENT_PACKAGES, type AgentId }
export { npmGlobalBinDir, pickWindowsExecutable } from './deps'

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

/** npm command line that removes `pkgs` from tri-agent's own folder. */
export function npmUninstallArgs(pkgs: string[], dir: string): string[] {
  return ['uninstall', '--global', '--prefix', appNpmPrefix(dir), '--cache', appNpmCache(dir), '--no-fund', '--no-audit', ...pkgs]
}

/** Legacy packages of an agent that are installed in tri-agent's npm prefix. */
export function installedLegacyPackages(agentId: AgentId, dir: string, windows = isWindows): string[] {
  const prefix = appNpmPrefix(dir)
  const modules = windows ? path.join(prefix, 'node_modules') : path.join(prefix, 'lib', 'node_modules')
  return (AGENT_PACKAGES[agentId].legacy ?? []).filter((pkg) => fs.existsSync(path.join(modules, ...pkg.split('/'))))
}

/** Copy of env with `dirs` put first on PATH (whatever case the PATH key has). */
export function withPathFirst(env: NodeJS.ProcessEnv, dirs: string[]): NodeJS.ProcessEnv {
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  const out = { ...env }
  out[pathKey] = [...new Set(dirs), env[pathKey]].filter(Boolean).join(path.delimiter)
  return out
}

let activeAbort: AbortController | null = null

/** Run one install at a time; `cancelInstall` aborts it. */
function runInstall(
  work: (log: (s: string) => void, signal: AbortSignal) => Promise<void>,
  onData: (chunk: string) => void,
  onDone: (success: boolean, err?: string) => void,
) {
  if (activeAbort) return onDone(false, 'another install is running')
  const abort = new AbortController()
  activeAbort = abort
  work(onData, abort.signal).then(
    () => onDone(true),
    (err) => onDone(false, abort.signal.aborted ? 'cancelled' : err instanceof Error ? err.message : String(err)),
  ).finally(() => {
    if (activeAbort === abort) activeAbort = null
    invalidate()
  })
}

/**
 * Install a private copy of an agent into tri-agent's folder. Uses the Node.js
 * the user picked (or the system's), downloading a private Node.js first when
 * there's none to use.
 */
export function installAgent(
  agentId: AgentId,
  onData: (chunk: string) => void,
  onDone: (success: boolean, err?: string) => void,
) {
  const { pkg } = AGENT_PACKAGES[agentId]
  runInstall(async (log, signal) => {
    const node = await ensureNode(log, signal)
    const dir = depsDir()
    fs.mkdirSync(dir, { recursive: true })
    log(`installing ${pkg} into ${appNpmPrefix(dir)}\n`)

    // Postinstall scripts run with the same tools the agent will get.
    const te = toolEnv(await toolStatuses(), dir)
    const env = withPathFirst({ ...process.env, ...te.env, npm_config_update_notifier: 'false' }, [path.dirname(node), ...te.pathDirs])
    const ctx: InstallCtx = { dir, log, signal }

    // Run npm through the chosen node directly, so the install doesn't depend
    // on which npm (if any) is first on PATH. npm-cli.js ships beside node in
    // both the official installer and the zip.
    const npmCli = npmCliFor(node)
    const npm = (args: string[]) => fs.existsSync(npmCli)
      ? runLogged(ctx, node, [npmCli, ...args], { env })
      // Some Node setups (e.g. Volta shims) keep npm elsewhere. Since Node
      // 20.12.2 (CVE-2024-27980) a .cmd needs shell: true; the args are our
      // own constants and paths under the app's folder.
      : runLogged(ctx, isWindows ? 'npm.cmd' : 'npm', args.map((a) => (isWindows && /\s/.test(a) ? `"${a}"` : a)), {
        env, shell: isWindows,
      })

    // An old package that owns the same command would make npm refuse (EEXIST).
    const legacy = installedLegacyPackages(agentId, dir)
    if (legacy.length) {
      log(`removing the old ${legacy.join(', ')} first\n`)
      await npm(npmUninstallArgs(legacy, dir))
    }
    return npm(npmInstallArgs(pkg, dir))
  }, onData, onDone)
}

/** Install tri-agent's own copy of a developer tool (Node.js, Git, Python, Rust). */
export function installToolTask(
  id: ToolId,
  onData: (chunk: string) => void,
  onDone: (success: boolean, err?: string) => void,
) {
  runInstall((log, signal) => installTool(id, log, signal), onData, onDone)
}

export function cancelInstall() {
  activeAbort?.abort()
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
