// Where tri-agent gets its dependencies: the agent CLIs and the developer
// tools they use (Node.js + npm, Git, Python, Rust; see tools.ts).
//
// Each one has up to two sources:
//   system: already installed on this PC (PATH, or where its usual
//           installers put it)
//   app:    a private copy tri-agent installed into its own folder (depsDir)
//
// Private copies never touch global npm, PATH, the registry or the user's
// home: everything, including the tools' caches, lives under depsDir, and
// deleting it removes all of it. The Windows uninstaller does exactly that
// (build/installer.nsh).
import * as fs from 'fs'
import * as path from 'path'
import { AGENT_IDS, AGENT_PACKAGES, type AgentId } from './packages'
import {
  TOOL_IDS, type DepStatus, type DepsReport, type Found, type Source, type SourcePref, type ToolId, type ToolStatus,
} from '../shared/deps'
import { execFileAsync, exeNames, findOnPath, firstExisting, isFile, isInside, isWindows, onPath } from './probe'
import { TOOLS, MIN_NODE_MAJOR } from './tools'
import type { FetchLike, InstallCtx, Log } from './fetcher'

export type { DepStatus, DepsReport, Found, Source, SourcePref, ToolId, ToolStatus, FetchLike }
export { exeNames, isInside, pickWindowsExecutable } from './probe'
export { MIN_NODE_MAJOR, npmCliFor, parseNodeVersion } from './tools'
export { shasumFor } from './fetcher'

export interface DepsSettings {
  tools?: Partial<Record<ToolId, SourcePref>>
  agents?: Partial<Record<AgentId, SourcePref>>
}

// ── Paths ────────────────────────────────────────────

/**
 * tri-agent's dependency folder. On Windows it lives in %LOCALAPPDATA% (not
 * the roaming profile, which shouldn't carry hundreds of MB of binaries).
 */
export function defaultDepsDir(userData: string, env: NodeJS.ProcessEnv = process.env, windows = isWindows): string {
  if (windows && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'tri-agent', 'deps')
  return path.join(userData, 'deps')
}

/** Directory where `npm install -g` puts executables for a given npm prefix. */
export function npmGlobalBinDir(prefix: string, windows = isWindows): string {
  return windows ? prefix : path.join(prefix, 'bin')
}

export const appNpmPrefix = (dir: string) => path.join(dir, 'npm')
export const appNpmCache  = (dir: string) => path.join(dir, 'npm-cache')

/**
 * Folders where each CLI's own installer, and the usual package managers, put
 * executables. Checked after PATH, so an install still counts when its folder
 * isn't on tri-agent's PATH (e.g. PATH changed after Windows logon).
 */
export function commonAgentDirs(agent: AgentId, env: NodeJS.ProcessEnv = process.env, windows = isWindows): string[] {
  const home = env.USERPROFILE || env.HOME || ''
  const dirs: string[] = []
  const add = (...parts: (string | undefined)[]) => {
    if (parts.every(Boolean)) dirs.push(path.join(...(parts as string[])))
  }

  // Each CLI's own installer
  if (agent === 'claude') {
    add(home, '.local', 'bin')                 // native installer
    add(home, '.claude', 'local')              // older "local" install
  }
  if (agent === 'opencode') add(home, '.opencode', 'bin')

  // Package managers
  if (windows) {
    add(env.APPDATA, 'npm')                    // npm -g default prefix
    add(env.LOCALAPPDATA, 'pnpm')
    add(home, 'scoop', 'shims')
    add(env.LOCALAPPDATA, 'Volta', 'bin')
  } else {
    add(home, '.local', 'bin')
    add(home, '.npm-global', 'bin')
    dirs.push('/usr/local/bin', '/opt/homebrew/bin')
  }
  add(home, '.bun', 'bin')
  return [...new Set(dirs)]
}

// ── Pure decisions ───────────────────────────────────

/** Which copy to use, given the user's choice and what's available. */
export function chooseSource(pref: SourcePref, hasSystem: boolean, hasApp: boolean): Source | null {
  if (pref === 'system') return hasSystem ? 'system' : null
  if (pref === 'app') return hasApp ? 'app' : null
  return hasSystem ? 'system' : hasApp ? 'app' : null
}

const isPref = (v: unknown): v is SourcePref => v === 'auto' || v === 'system' || v === 'app'
export const isToolId = (v: unknown): v is ToolId => (TOOL_IDS as unknown[]).includes(v)
const isAgent = (v: unknown): v is AgentId => (AGENT_IDS as unknown[]).includes(v)

export function readSettings(file: string): DepsSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    const out: DepsSettings = {}
    const pick = <K extends string>(obj: unknown, ids: K[]) => {
      const res: Partial<Record<K, SourcePref>> = {}
      if (obj && typeof obj === 'object') for (const id of ids) if (isPref((obj as any)[id])) res[id] = (obj as any)[id]
      return res
    }
    if (raw?.tools) out.tools = pick(raw.tools, TOOL_IDS)
    if (raw?.agents) out.agents = pick(raw.agents, AGENT_IDS)
    return out
  } catch {
    return {}
  }
}

export function writeSettings(file: string, settings: DepsSettings) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(settings, null, 2))
}

// ── Probing the system ───────────────────────────────

let systemNpmPrefix: Promise<string | null> | null = null

/** The system npm's global prefix (where `npm i -g` normally installs). */
function npmGlobalPrefix(): Promise<string | null> {
  systemNpmPrefix ??= execFileAsync(isWindows ? 'npm.cmd' : 'npm', ['prefix', '--global'], {
    shell: isWindows, // .cmd files need a shell since Node 20.12.2 (CVE-2024-27980); args are constant
    timeout: 15000,
    windowsHide: true,
  })
    .then(({ stdout }) => stdout.trim() || null)
    .catch(() => null)
  return systemNpmPrefix
}

export async function findSystemAgent(agent: AgentId, dir: string): Promise<Found | null> {
  const { cmd } = AGENT_PACKAGES[agent]
  const hit = await findOnPath(cmd, dir)
  if (hit) return { path: hit }

  const dirs = commonAgentDirs(agent)
  const prefix = await npmGlobalPrefix()
  if (prefix) dirs.unshift(npmGlobalBinDir(prefix))
  const found = firstExisting(dirs, exeNames(cmd), dir)
  return found ? { path: found } : null
}

export function findAppAgent(agent: AgentId, dir: string): Found | null {
  const found = firstExisting([npmGlobalBinDir(appNpmPrefix(dir))], exeNames(AGENT_PACKAGES[agent].cmd))
  return found ? { path: found } : null
}

/** First copy of a tool on PATH or in its usual folders that actually runs. */
async function findSystemTool(id: ToolId, dir: string): Promise<{ found: Found | null; note?: string }> {
  const def = TOOLS[id]
  const names = isWindows ? [`${def.cmd}.exe`] : [def.cmd]
  const candidates = [
    ...(await onPath(def.cmd)).filter((p) => !isWindows || p.toLowerCase().endsWith('.exe')),
    ...def.commonDirs(process.env).map((d) => path.join(d, names[0])),
  ].filter((p) => !isInside(p, dir) && !def.ignore?.(p) && isFile(p))

  let note: string | undefined
  for (const file of [...new Set(candidates)]) {
    const probe = await def.probe(file)
    if (probe.ok) return { found: { path: file, version: probe.version } }
    note ??= probe.note
  }
  return { found: null, note }
}

async function findAppTool(id: ToolId, dir: string): Promise<Found | null> {
  const file = TOOLS[id].appExe(dir)
  if (!file) return null
  return { path: file, version: (await TOOLS[id].probe(file)).version }
}

// ── The configured instance ──────────────────────────

let depsDirValue: string | null = null

/** Called once at startup with tri-agent's dependency folder. */
export function configureDeps(dir: string) {
  depsDirValue = dir
  invalidate()
}

export function depsDir(): string {
  if (!depsDirValue) throw new Error('configureDeps() was not called')
  return depsDirValue
}

const settingsFile = () => path.join(depsDir(), 'settings.json')

export function setPreference(target: ToolId | AgentId, pref: SourcePref) {
  if (!isPref(pref)) throw new Error(`bad source: ${pref}`)
  const s = readSettings(settingsFile())
  if (isToolId(target)) s.tools = { ...s.tools, [target]: pref }
  else if (isAgent(target)) s.agents = { ...s.agents, [target]: pref }
  else throw new Error(`unknown dependency: ${target}`)
  writeSettings(settingsFile(), s)
  invalidate()
}

function status(system: Found | null, app: Found | null, preferred: SourcePref, note?: string): DepStatus {
  return { system, app, preferred, active: chooseSource(preferred, !!system, !!app), note }
}

// Probing runs a handful of `--version`s; reuse the result for a few seconds
// so opening a chat right after the launcher refreshed doesn't redo it.
let toolsCache: { at: number; value: Promise<Record<ToolId, ToolStatus>> } | null = null

/** Forget cached tool lookups (after an install or a settings change). */
export function invalidate() {
  toolsCache = null
}

export function toolStatuses(): Promise<Record<ToolId, ToolStatus>> {
  if (toolsCache && Date.now() - toolsCache.at < 5000) return toolsCache.value
  const dir = depsDir()
  const prefs = readSettings(settingsFile()).tools ?? {}
  // One tool failing to probe must never hide the others (or the launcher).
  const safe = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback)
  const value = Promise.all(TOOL_IDS.map(async (id) => {
    const [{ found, note }, app] = await Promise.all([
      safe(findSystemTool(id, dir), { found: null as Found | null, note: undefined as string | undefined }),
      safe(findAppTool(id, dir), null),
    ])
    const st: ToolStatus = { ...status(found, app, prefs[id] ?? 'auto', note), name: TOOLS[id].name, installable: TOOLS[id].installable }
    return [id, st] as const
  })).then((entries) => Object.fromEntries(entries) as Record<ToolId, ToolStatus>)
  toolsCache = { at: Date.now(), value }
  value.catch(() => { if (toolsCache?.value === value) toolsCache = null })
  return value
}

export async function agentStatus(agent: AgentId): Promise<DepStatus> {
  const dir = depsDir()
  const pref = readSettings(settingsFile()).agents?.[agent] ?? 'auto'
  const system = await findSystemAgent(agent, dir).catch(() => null)
  let app: Found | null = null
  try { app = findAppAgent(agent, dir) } catch {}
  const st = status(system, app, pref)
  const legacy = st.active ? legacyPackageOf(agent, st[st.active]!.path) : null
  if (legacy) {
    st.outdated = `This ${AGENT_PACKAGES[agent].cmd} is the old ${legacy} package, which no longer gets updates. ` +
      `Update installs ${AGENT_PACKAGES[agent].pkg} into tri-agent's folder.`
  }
  return st
}

/**
 * The deprecated package an agent executable belongs to, if any. npm's
 * Windows shims (.cmd/.ps1) and Unix symlinks both name the package path.
 */
export function legacyPackageOf(agent: AgentId, exe: string): string | null {
  const legacy = AGENT_PACKAGES[agent].legacy
  if (!legacy?.length) return null
  let text = ''
  try { text += fs.realpathSync(exe) + '\n' } catch {}
  try {
    if (fs.statSync(exe).size < 64 * 1024) text += fs.readFileSync(exe, 'utf8')
  } catch {}
  const norm = text.replace(/\\/g, '/')
  return legacy.find((pkg) => norm.includes(`node_modules/${pkg}/`)) ?? null
}

export async function report(): Promise<DepsReport> {
  const [tools, ...agents] = await Promise.all([toolStatuses(), ...AGENT_IDS.map(agentStatus)])
  return {
    depsDir: depsDir(),
    tools,
    agents: Object.fromEntries(AGENT_IDS.map((id, i) => [id, agents[i]])) as Record<AgentId, DepStatus>,
  }
}

/**
 * PATH folders and env vars that give a process the tools the user picked.
 * A private copy brings its folders plus env that keeps its caches and homes
 * (npm cache, CARGO_HOME, uv's dirs) in tri-agent's folder. A system copy
 * found outside PATH gets its folder added.
 */
export function toolEnv(tools: Record<ToolId, ToolStatus>, dir: string): { pathDirs: string[]; env: Record<string, string> } {
  const pathDirs: string[] = []
  const env: Record<string, string> = {}
  for (const id of TOOL_IDS) {
    const st = tools[id]
    if (st.active === 'app') {
      pathDirs.push(...TOOLS[id].appPathDirs(dir))
      Object.assign(env, TOOLS[id].appEnv(dir))
    } else if (st.active === 'system') {
      pathDirs.push(path.dirname(st.system!.path))
    }
  }
  return { pathDirs, env }
}

// Extra env every agent gets (the git sign-in). Set by main, so this module
// stays free of Electron imports.
let extraAgentEnv: () => Record<string, string> = () => ({})
export function setExtraAgentEnv(fn: () => Record<string, string>) {
  extraAgentEnv = fn
}

export interface ResolvedAgent {
  exe: string
  source: Source
  /** Folders to put first on the agent's PATH: its own, then the tools'. */
  pathDirs: string[]
  /** Env for the private tool copies in use, and the git sign-in. */
  env: Record<string, string>
}

/** The agent executable to launch, per the user's choice, or null if it isn't available. */
export async function resolveAgent(agent: AgentId): Promise<ResolvedAgent | null> {
  const [st, tools] = await Promise.all([agentStatus(agent), toolStatuses()])
  if (!st.active) return null
  const file = st[st.active]!.path
  const te = toolEnv(tools, depsDir())
  return { exe: file, source: st.active, pathDirs: [path.dirname(file), ...te.pathDirs], env: { ...te.env, ...extraAgentEnv() } }
}

// ── Installing private copies ────────────────────────

/** Install tri-agent's own copy of a tool. */
export async function installTool(id: ToolId, log: Log, signal?: AbortSignal, fetch?: FetchLike): Promise<void> {
  const def = TOOLS[id]
  if (!def.installable) throw new Error(`tri-agent can't install its own ${def.name} on this platform`)
  const ctx: InstallCtx = { dir: depsDir(), log, signal, fetch }
  try {
    await def.install(ctx)
  } finally {
    invalidate()
  }
}

/**
 * The Node.js to install CLIs with: the user's choice if available, otherwise
 * tri-agent's own copy, downloading it on first use. Throws if the user asked
 * for the system's Node and there isn't a usable one.
 */
export async function ensureNode(log: Log, signal?: AbortSignal, fetch?: FetchLike): Promise<string> {
  const st = (await toolStatuses()).node
  if (st.active) return st[st.active]!.path
  if (st.preferred === 'system') {
    throw new Error(st.note ?? `Node.js ${MIN_NODE_MAJOR}+ isn't installed on this PC. Switch Node.js to tri-agent's own copy, or install Node.js.`)
  }
  if (st.note) log(`${st.note}; using a private copy instead.\n`)
  await installTool('node', log, signal, fetch)
  const file = TOOLS.node.appExe(depsDir())
  if (!file) throw new Error('Node.js install finished but node is missing')
  return file
}
