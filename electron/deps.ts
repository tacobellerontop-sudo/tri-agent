// Where tri-agent gets Node.js and the agent CLIs from.
//
// Each dependency has up to two sources:
//   system: already installed on this PC (PATH, npm's global folder, or the
//           place the tool's own installer uses)
//   app:    a private copy tri-agent installed into its own folder (depsDir)
//
// Private copies never touch global npm, PATH or the user's home: Node.js is
// unpacked into depsDir/node, the CLIs are installed with
// `npm install --global --prefix depsDir/npm`, and npm's cache is
// depsDir/npm-cache. Deleting depsDir removes all of it, and the Windows
// uninstaller does exactly that (build/installer.nsh).
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { promisify } from 'util'
import * as fs from 'fs'
import * as path from 'path'
import { AGENT_IDS, AGENT_PACKAGES, type AgentId } from './packages'
import type { DepStatus, DepsReport, Found, Source, SourcePref } from '../shared/deps'

const execFileAsync = promisify(execFile)
const isWindows = process.platform === 'win32'

export type { DepStatus, DepsReport, Found, Source, SourcePref }

export interface DepsSettings {
  node?: SourcePref
  agents?: Partial<Record<AgentId, SourcePref>>
}

/** Agent CLIs need Node 18 or newer. */
export const MIN_NODE_MAJOR = 18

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

export const appNodeDir    = (depsDir: string) => path.join(depsDir, 'node')
export const appNpmPrefix  = (depsDir: string) => path.join(depsDir, 'npm')
export const appNpmCache   = (depsDir: string) => path.join(depsDir, 'npm-cache')

/** node executable inside an unpacked Node.js distribution. */
export function nodeExeIn(distDir: string, windows = isWindows): string {
  return windows ? path.join(distDir, 'node.exe') : path.join(distDir, 'bin', 'node')
}

/** npm's entry script that ships next to a given node executable. */
export function npmCliFor(nodeExe: string, windows = isWindows): string {
  const dir = path.dirname(nodeExe)
  return windows
    ? path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    : path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
}

/** Names an executable can have on disk, in order of preference. */
export function exeNames(cmd: string, windows = isWindows): string[] {
  return windows ? [`${cmd}.exe`, `${cmd}.cmd`, `${cmd}.bat`] : [cmd]
}

/** Is `p` inside `dir` (or equal to it)? Case-insensitive on Windows. */
export function isInside(p: string, dir: string, windows = isWindows): boolean {
  const norm = (s: string) => {
    const r = path.resolve(s)
    return windows ? r.toLowerCase() : r
  }
  const rel = path.relative(norm(dir), norm(p))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * From `where` output, pick the file Windows can actually launch.
 * npm writes three shims per bin (`claude` for sh, `claude.cmd`, `claude.ps1`);
 * only .exe/.cmd/.bat are runnable without a shell, and .exe is preferred.
 */
export function pickWindowsExecutable(candidates: string[]): string | null {
  const clean = candidates.map((c) => c.trim()).filter(Boolean)
  for (const ext of ['.exe', '.cmd', '.bat']) {
    const hit = clean.find((c) => c.toLowerCase().endsWith(ext))
    if (hit) return hit
  }
  return null
}

/**
 * Folders where each CLI's own installers, and the usual package managers,
 * put executables. Checked after PATH, so an install still counts when its
 * folder isn't on tri-agent's PATH (e.g. PATH changed after Windows logon).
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

/** Common Node.js install locations, checked after PATH. */
export function commonNodeDirs(env: NodeJS.ProcessEnv = process.env, windows = isWindows): string[] {
  const dirs: string[] = []
  if (windows) {
    if (env.NVM_SYMLINK) dirs.push(env.NVM_SYMLINK)
    if (env.ProgramFiles) dirs.push(path.join(env.ProgramFiles, 'nodejs'))
    if (env['ProgramFiles(x86)']) dirs.push(path.join(env['ProgramFiles(x86)']!, 'nodejs'))
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'Programs', 'nodejs'))
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'Volta', 'bin'))
  } else {
    dirs.push('/usr/local/bin', '/usr/bin', '/opt/homebrew/bin')
  }
  return dirs
}

export function commonGitDirs(env: NodeJS.ProcessEnv = process.env, windows = isWindows): string[] {
  if (!windows) return ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']
  const dirs: string[] = []
  for (const pf of [env.ProgramFiles, env['ProgramFiles(x86)']]) if (pf) dirs.push(path.join(pf, 'Git', 'cmd'))
  if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'Programs', 'Git', 'cmd'))
  return dirs
}

// ── Pure decisions ───────────────────────────────────

export function parseNodeVersion(v: string): { major: number; minor: number; patch: number } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim())
  return m ? { major: +m[1], minor: +m[2], patch: +m[3] } : null
}

/** Which copy to use, given the user's choice and what's available. */
export function chooseSource(pref: SourcePref, hasSystem: boolean, hasApp: boolean): Source | null {
  if (pref === 'system') return hasSystem ? 'system' : null
  if (pref === 'app') return hasApp ? 'app' : null
  return hasSystem ? 'system' : hasApp ? 'app' : null
}

const isPref = (v: unknown): v is SourcePref => v === 'auto' || v === 'system' || v === 'app'

export function readSettings(file: string): DepsSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    const out: DepsSettings = {}
    if (isPref(raw?.node)) out.node = raw.node
    if (raw?.agents && typeof raw.agents === 'object') {
      out.agents = {}
      for (const id of AGENT_IDS) if (isPref(raw.agents[id])) out.agents[id] = raw.agents[id]
    }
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

function firstExisting(dirs: string[], names: string[], exclude?: string): string | null {
  for (const dir of dirs) {
    for (const name of names) {
      const full = path.join(dir, name)
      if ((!exclude || !isInside(full, exclude)) && isFile(full)) return full
    }
  }
  return null
}

function isFile(p: string) {
  try { return fs.statSync(p).isFile() } catch { return false }
}

/** Every match for `cmd` on PATH, in PATH order. */
async function onPath(cmd: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(isWindows ? 'where' : 'which', isWindows ? [cmd] : ['-a', cmd], {
      timeout: 10000,
      windowsHide: true,
    })
    return stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  } catch {
    return []
  }
}

/** First runnable match on PATH that isn't inside `exclude`. */
async function findOnPath(cmd: string, exclude?: string): Promise<string | null> {
  const hits = (await onPath(cmd)).filter((p) => !exclude || !isInside(p, exclude))
  return isWindows ? pickWindowsExecutable(hits) : hits[0] ?? null
}

async function nodeVersion(exe: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(exe, ['--version'], { timeout: 10000, windowsHide: true })
    return stdout.trim() || undefined
  } catch {
    return undefined
  }
}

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

export async function findSystemAgent(agent: AgentId, depsDir: string): Promise<Found | null> {
  const { cmd } = AGENT_PACKAGES[agent]
  const names = exeNames(cmd)

  const hit = await findOnPath(cmd, depsDir)
  if (hit) return { path: hit }

  const dirs = commonAgentDirs(agent)
  const prefix = await npmGlobalPrefix()
  if (prefix) dirs.unshift(npmGlobalBinDir(prefix))
  const found = firstExisting(dirs, names, depsDir)
  return found ? { path: found } : null
}

export function findAppAgent(agent: AgentId, depsDir: string): Found | null {
  const { cmd } = AGENT_PACKAGES[agent]
  const found = firstExisting([npmGlobalBinDir(appNpmPrefix(depsDir))], exeNames(cmd))
  return found ? { path: found } : null
}

async function findSystemNode(depsDir: string): Promise<{ found: Found | null; note?: string }> {
  const candidates = [
    ...(await onPath('node')).filter((p) => !isWindows || p.toLowerCase().endsWith('.exe')),
    ...commonNodeDirs().map((d) => nodeExeInDir(d)),
  ].filter((p) => !isInside(p, depsDir) && isFile(p))

  let note: string | undefined
  for (const exe of [...new Set(candidates)]) {
    const version = await nodeVersion(exe)
    const v = version && parseNodeVersion(version)
    if (v && v.major >= MIN_NODE_MAJOR) return { found: { path: exe, version } }
    if (version) note ??= `Node ${version} at ${exe} is too old (needs ${MIN_NODE_MAJOR}+)`
  }
  return { found: null, note }
}

/** node executable directly inside a bin-style folder (not a distribution root). */
function nodeExeInDir(dir: string) {
  return path.join(dir, isWindows ? 'node.exe' : 'node')
}

async function findAppNode(depsDir: string): Promise<Found | null> {
  const exe = nodeExeIn(appNodeDir(depsDir))
  if (!isFile(exe)) return null
  return { path: exe, version: await nodeVersion(exe) }
}

async function findGit(): Promise<Found | null> {
  const hit = await findOnPath('git')
  if (hit) return { path: hit }
  const found = firstExisting(commonGitDirs(), exeNames('git'))
  return found ? { path: found } : null
}

// ── The configured instance ──────────────────────────

let depsDirValue: string | null = null

/** Called once at startup with tri-agent's dependency folder. */
export function configureDeps(dir: string) {
  depsDirValue = dir
}

export function depsDir(): string {
  if (!depsDirValue) throw new Error('configureDeps() was not called')
  return depsDirValue
}

const settingsFile = () => path.join(depsDir(), 'settings.json')

export function setPreference(target: 'node' | AgentId, pref: SourcePref) {
  if (!isPref(pref)) throw new Error(`bad source: ${pref}`)
  const s = readSettings(settingsFile())
  if (target === 'node') s.node = pref
  else if ((AGENT_IDS as string[]).includes(target)) s.agents = { ...s.agents, [target]: pref }
  else throw new Error(`unknown dependency: ${target}`)
  writeSettings(settingsFile(), s)
}

function status(system: Found | null, app: Found | null, preferred: SourcePref, note?: string): DepStatus {
  return { system, app, preferred, active: chooseSource(preferred, !!system, !!app), note }
}

export async function nodeStatus(): Promise<DepStatus> {
  const dir = depsDir()
  const pref = readSettings(settingsFile()).node ?? 'auto'
  const [{ found, note }, app] = await Promise.all([findSystemNode(dir), findAppNode(dir)])
  return status(found, app, pref, note)
}

export async function agentStatus(agent: AgentId): Promise<DepStatus> {
  const dir = depsDir()
  const pref = readSettings(settingsFile()).agents?.[agent] ?? 'auto'
  const system = await findSystemAgent(agent, dir)
  return status(system, findAppAgent(agent, dir), pref)
}

export async function report(): Promise<DepsReport> {
  const [node, git, ...agents] = await Promise.all([nodeStatus(), findGit(), ...AGENT_IDS.map(agentStatus)])
  return {
    depsDir: depsDir(),
    node,
    git,
    agents: Object.fromEntries(AGENT_IDS.map((id, i) => [id, agents[i]])) as Record<AgentId, DepStatus>,
  }
}

export interface ResolvedAgent {
  exe: string
  source: Source
  /** Folders to put first on the agent's PATH (its own folder, and Node's). */
  pathDirs: string[]
}

/** The agent executable to launch, per the user's choice, or null if it isn't available. */
export async function resolveAgent(agent: AgentId): Promise<ResolvedAgent | null> {
  const st = await agentStatus(agent)
  if (!st.active) return null
  const exe = st[st.active]!.path
  const pathDirs = [path.dirname(exe)]
  // npm's .cmd shims run `node`: make sure it's the Node the user chose. A
  // system CLI keeps using whatever node its own install relies on (PATH).
  if (st.active === 'app') {
    const node = await nodeStatus()
    if (node.active) pathDirs.push(path.dirname(node[node.active]!.path))
  }
  return { exe, source: st.active, pathDirs }
}

// ── Private Node.js download ─────────────────────────

export interface NodeRelease {
  version: string
  files: string[]
  lts: string | false
}

/** Name in index.json's `files` list, and the download's file name, for this platform. */
export function nodeDistFor(version: string, platform = process.platform, arch = process.arch) {
  const a = arch === 'arm64' ? 'arm64' : 'x64'
  if (platform === 'win32') return { key: `win-${a}-zip`, file: `node-${version}-win-${a}.zip`, root: `node-${version}-win-${a}` }
  if (platform === 'darwin') return { key: `osx-${a}-tar`, file: `node-${version}-darwin-${a}.tar.xz`, root: `node-${version}-darwin-${a}` }
  return { key: `linux-${a}`, file: `node-${version}-linux-${a}.tar.xz`, root: `node-${version}-linux-${a}` }
}

/** Newest LTS release that has a build for this platform. index.json is newest first. */
export function pickNodeRelease(index: NodeRelease[], platform = process.platform, arch = process.arch): NodeRelease | null {
  return index.find((r) => r.lts && r.files.includes(nodeDistFor(r.version, platform, arch).key)) ?? null
}

/** The expected sha256 for `file` from a SHASUMS256.txt body. */
export function shasumFor(shasums: string, file: string): string | null {
  for (const line of shasums.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim())
    if (m && m[2] === file) return m[1].toLowerCase()
  }
  return null
}

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>

const NODE_DIST = 'https://nodejs.org/dist'

/**
 * Download the newest LTS Node.js, check it against nodejs.org's SHASUMS256,
 * and unpack it to depsDir/node. Returns the node executable.
 */
export async function downloadNode(
  dir: string,
  log: (line: string) => void,
  opts: { fetch?: FetchLike; signal?: AbortSignal } = {},
): Promise<string> {
  const doFetch = opts.fetch ?? (globalThis.fetch as FetchLike)
  const get = async (url: string) => {
    const res = await doFetch(url, { signal: opts.signal })
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
    return res
  }

  log('looking up the latest Node.js LTS...\n')
  const index = (await (await get(`${NODE_DIST}/index.json`)).json()) as NodeRelease[]
  const release = pickNodeRelease(index)
  if (!release) throw new Error(`no Node.js LTS build for ${process.platform}-${process.arch}`)
  const dist = nodeDistFor(release.version)

  const expected = shasumFor(await (await get(`${NODE_DIST}/${release.version}/SHASUMS256.txt`)).text(), dist.file)
  if (!expected) throw new Error(`${dist.file} is missing from SHASUMS256.txt`)

  fs.mkdirSync(dir, { recursive: true })
  const work = fs.mkdtempSync(path.join(dir, '.node-download-'))
  try {
    const archive = path.join(work, dist.file)
    log(`downloading Node.js ${release.version} into tri-agent's folder...\n`)
    const res = await get(`${NODE_DIST}/${release.version}/${dist.file}`)
    const total = Number(res.headers.get('content-length')) || 0
    const hash = createHash('sha256')
    const out = fs.createWriteStream(archive)
    let received = 0
    let shown = 0
    try {
      const reader = res.body!.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        hash.update(value)
        if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
        received += value.length
        const pct = total ? Math.floor((received / total) * 10) * 10 : 0
        if (pct > shown) { shown = pct; log(`  ${pct}%\n`) }
      }
    } finally {
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())))
    }
    if (hash.digest('hex') !== expected) throw new Error('Node.js download failed its checksum; try again')

    log('unpacking...\n')
    const unpacked = path.join(work, 'x')
    fs.mkdirSync(unpacked)
    await extract(archive, unpacked)

    const target = appNodeDir(dir)
    fs.rmSync(target, { recursive: true, force: true })
    fs.renameSync(path.join(unpacked, dist.root), target)
    const exe = nodeExeIn(target)
    if (!isFile(exe)) throw new Error(`unpacked Node.js has no ${path.basename(exe)}`)
    log(`✓ Node.js ${release.version} ready\n`)
    return exe
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

async function extract(archive: string, into: string) {
  if (!isWindows) {
    await execFileAsync('tar', ['-xJf', archive, '-C', into])
    return
  }
  // Windows 10 1803+ ships bsdtar, which reads zip. Fall back to PowerShell.
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  try {
    await execFileAsync(tar, ['-xf', archive, '-C', into], { windowsHide: true, timeout: 10 * 60_000 })
  } catch {
    const ps = `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${into.replace(/'/g, "''")}' -Force`
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      timeout: 10 * 60_000,
    })
  }
}

/**
 * The Node.js to install CLIs with: the user's choice if available, otherwise
 * tri-agent's own copy, downloading it on first use. Throws if the user asked
 * for the system's Node and there isn't a usable one.
 */
export async function ensureNode(log: (line: string) => void, signal?: AbortSignal, fetch?: FetchLike): Promise<string> {
  const st = await nodeStatus()
  if (st.active) return st[st.active]!.path
  if (st.preferred === 'system') {
    throw new Error(st.note ?? `Node.js ${MIN_NODE_MAJOR}+ isn't installed on this PC. Switch Node to tri-agent's own copy, or install Node.js.`)
  }
  if (st.note) log(`${st.note}; using a private copy instead.\n`)
  return downloadNode(depsDir(), log, { signal, fetch })
}
