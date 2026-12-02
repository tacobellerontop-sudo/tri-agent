// Developer tools tri-agent can find on the PC or install privately:
// Node.js (with npm), Git, Python (via uv) and Rust (via rustup).
//
// A private copy lives entirely inside tri-agent's deps folder, including the
// tool's own caches and homes (npm cache, uv cache, RUSTUP_HOME/CARGO_HOME),
// so deleting that folder removes every trace of it.
import * as fs from 'fs'
import * as path from 'path'
import type { ToolId } from '../shared/deps'
import {
  downloadVerified, get, moveInto, runLogged, shasumFor, unpack, withWorkDir, type InstallCtx,
} from './fetcher'
import { exe, isFile, isWindows, subdirs, versionOf } from './probe'

export interface Probe {
  ok: boolean
  version?: string
  note?: string
}

export interface ToolDef {
  name: string
  /** Command looked up on PATH. */
  cmd: string
  /** Checks a found executable and reads its version. */
  probe(file: string): Promise<Probe>
  /** Where the tool's usual installers put it, checked after PATH. */
  commonDirs(env: NodeJS.ProcessEnv): string[]
  /** PATH hits that only look like the tool (e.g. the Microsoft Store python stub). */
  ignore?(file: string): boolean
  /** The private copy's executable, if installed. */
  appExe(dir: string): string | null
  /** Folders to put on an agent's PATH when the private copy is used. */
  appPathDirs(dir: string): string[]
  /** Extra env for the private copy (keeps the tool's own caches in the deps folder). */
  appEnv(dir: string): Record<string, string>
  /** Can a private copy be installed on this platform? */
  installable: boolean
  install(ctx: InstallCtx): Promise<void>
}

const home = (env: NodeJS.ProcessEnv) => env.USERPROFILE || env.HOME || ''
const ifFile = (p: string) => (isFile(p) ? p : null)

// ── Node.js (+ npm) ──────────────────────────────────

/** Agent CLIs need Node 18 or newer. */
export const MIN_NODE_MAJOR = 18

export function parseNodeVersion(v: string): { major: number; minor: number; patch: number } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim())
  return m ? { major: +m[1], minor: +m[2], patch: +m[3] } : null
}

export const appNodeDir = (dir: string) => path.join(dir, 'node')

/** node executable inside an unpacked Node.js distribution. */
export function nodeExeIn(distDir: string, windows = isWindows): string {
  return windows ? path.join(distDir, 'node.exe') : path.join(distDir, 'bin', 'node')
}

/** npm's entry script that ships next to a given node executable. */
export function npmCliFor(nodeExe: string, windows = isWindows): string {
  const d = path.dirname(nodeExe)
  return windows
    ? path.join(d, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    : path.join(d, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
}

/** Does this node install ship npm (npm-cli.js, or an npm shim in the same folder)? */
export function hasNpm(nodeExe: string, windows = isWindows): boolean {
  const d = path.dirname(nodeExe)
  return isFile(npmCliFor(nodeExe, windows)) || isFile(path.join(d, windows ? 'npm.cmd' : 'npm'))
}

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

const NODE_DIST = 'https://nodejs.org/dist'

/** Newest Node.js LTS from nodejs.org, checked against SHASUMS256, unpacked to deps/node. */
export async function installNode(ctx: InstallCtx): Promise<string> {
  ctx.log('looking up the latest Node.js LTS...\n')
  const index = (await (await get(ctx, `${NODE_DIST}/index.json`)).json()) as NodeRelease[]
  const release = pickNodeRelease(index)
  if (!release) throw new Error(`no Node.js LTS build for ${process.platform}-${process.arch}`)
  const dist = nodeDistFor(release.version)
  const sha = shasumFor(await (await get(ctx, `${NODE_DIST}/${release.version}/SHASUMS256.txt`)).text(), dist.file)
  if (!sha) throw new Error(`${dist.file} is missing from SHASUMS256.txt`)

  return withWorkDir(ctx.dir, async (work) => {
    const archive = path.join(work, dist.file)
    await downloadVerified(ctx, `${NODE_DIST}/${release.version}/${dist.file}`, archive, sha, `Node.js ${release.version}`)
    ctx.log('unpacking...\n')
    await unpack(archive, path.join(work, 'x'))
    moveInto(path.join(work, 'x', dist.root), appNodeDir(ctx.dir))
    const file = nodeExeIn(appNodeDir(ctx.dir))
    if (!isFile(file)) throw new Error(`unpacked Node.js has no ${path.basename(file)}`)
    ctx.log(`✓ Node.js ${release.version} (with npm) ready\n`)
    return file
  })
}

const node: ToolDef = {
  name: 'Node.js + npm',
  cmd: 'node',
  async probe(file) {
    const version = await versionOf(file)
    const v = version && parseNodeVersion(version)
    if (!v) return { ok: false }
    if (v.major < MIN_NODE_MAJOR) return { ok: false, version, note: `Node ${version} at ${file} is too old (needs ${MIN_NODE_MAJOR}+)` }
    // Agents are installed with npm, so a node without npm next to it doesn't count.
    if (!hasNpm(file)) return { ok: false, version, note: `Node ${version} at ${file} has no npm` }
    return { ok: true, version }
  },
  commonDirs(env) {
    if (!isWindows) return ['/usr/local/bin', '/usr/bin', '/opt/homebrew/bin']
    const dirs: string[] = []
    if (env.NVM_SYMLINK) dirs.push(env.NVM_SYMLINK)
    for (const pf of [env.ProgramFiles, env['ProgramFiles(x86)']]) if (pf) dirs.push(path.join(pf, 'nodejs'))
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'Programs', 'nodejs'), path.join(env.LOCALAPPDATA, 'Volta', 'bin'))
    return dirs
  },
  appExe: (dir) => ifFile(nodeExeIn(appNodeDir(dir))),
  appPathDirs: (dir) => [path.dirname(nodeExeIn(appNodeDir(dir)))],
  appEnv: (dir) => ({ npm_config_cache: path.join(dir, 'npm-cache') }),
  installable: true,
  install: async (ctx) => { await installNode(ctx) },
}

// ── Git ──────────────────────────────────────────────

export const appGitDir = (dir: string) => path.join(dir, 'git')

interface GhAsset { name: string; browser_download_url: string; digest?: string | null }

/** MinGit (Git for Windows without the GUI) asset for this CPU. Skips the busybox variant. */
export function pickMinGitAsset(assets: GhAsset[], arch = process.arch): GhAsset | null {
  const re = arch === 'arm64' ? /^MinGit-[\d.]+-arm64\.zip$/ : /^MinGit-[\d.]+-64-bit\.zip$/
  return assets.find((a) => re.test(a.name)) ?? null
}

const git: ToolDef = {
  name: 'Git',
  cmd: 'git',
  async probe(file) {
    const out = await versionOf(file)
    const m = out && /git version (\S+)/.exec(out)
    return m ? { ok: true, version: m[1] } : { ok: false }
  },
  commonDirs(env) {
    if (!isWindows) return ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']
    const dirs: string[] = []
    for (const pf of [env.ProgramFiles, env['ProgramFiles(x86)']]) if (pf) dirs.push(path.join(pf, 'Git', 'cmd'))
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'Programs', 'Git', 'cmd'))
    dirs.push(path.join(home(env), 'scoop', 'shims'))
    return dirs
  },
  appExe: (dir) => ifFile(path.join(appGitDir(dir), 'cmd', exe('git'))),
  appPathDirs: (dir) => [path.join(appGitDir(dir), 'cmd')],
  appEnv: () => ({}),
  // MinGit is Windows-only; elsewhere git comes from the OS package manager.
  installable: isWindows,
  async install(ctx) {
    if (!isWindows) throw new Error('install git with your package manager')
    ctx.log('looking up the latest Git for Windows...\n')
    const rel = (await (await get(ctx, 'https://api.github.com/repos/git-for-windows/git/releases/latest', {
      Accept: 'application/vnd.github+json',
    })).json()) as { tag_name: string; assets: GhAsset[] }
    const asset = pickMinGitAsset(rel.assets)
    if (!asset) throw new Error(`no MinGit build in ${rel.tag_name}`)
    const sha = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1]
    if (!sha) throw new Error(`GitHub gave no checksum for ${asset.name}, so it can't be verified`)
    await withWorkDir(ctx.dir, async (work) => {
      const archive = path.join(work, asset.name)
      await downloadVerified(ctx, asset.browser_download_url, archive, sha, asset.name)
      ctx.log('unpacking...\n')
      await unpack(archive, path.join(work, 'x')) // MinGit's zip has no top-level folder
      moveInto(path.join(work, 'x'), appGitDir(ctx.dir))
    })
    ctx.log(`✓ Git ${rel.tag_name} ready\n`)
  },
}

// ── Python (installed with uv) ───────────────────────

export const appUvDir = (dir: string) => path.join(dir, 'uv')
export const appPythonDir = (dir: string) => path.join(dir, 'python')

/** uv's release asset for this platform. */
export function uvAssetFor(platform = process.platform, arch = process.arch): string {
  const a = arch === 'arm64' ? 'aarch64' : 'x86_64'
  if (platform === 'win32') return `uv-${a}-pc-windows-msvc.zip`
  if (platform === 'darwin') return `uv-${a}-apple-darwin.tar.gz`
  return `uv-${a}-unknown-linux-gnu.tar.gz`
}

/** The newest uv-managed CPython in deps/python. */
export function findAppPython(dir: string, windows = isWindows): string | null {
  for (const d of subdirs(appPythonDir(dir), /^cpython-/)) {
    const p = windows ? path.join(d, 'python.exe') : path.join(d, 'bin', 'python3')
    if (isFile(p)) return p
  }
  return null
}

function uvEnv(dir: string): Record<string, string> {
  return {
    UV_CACHE_DIR: path.join(dir, 'uv-cache'),
    UV_PYTHON_INSTALL_DIR: appPythonDir(dir),
    UV_TOOL_DIR: path.join(dir, 'uv-tools'),
    UV_TOOL_BIN_DIR: path.join(dir, 'uv-tools', 'bin'),
    // Don't drop python.exe into ~/.local/bin or register it with Windows.
    UV_PYTHON_INSTALL_BIN: '0',
    UV_PYTHON_INSTALL_REGISTRY: '0',
    PIP_CACHE_DIR: path.join(dir, 'pip-cache'),
  }
}

const python: ToolDef = {
  name: 'Python',
  cmd: isWindows ? 'python' : 'python3',
  async probe(file) {
    const out = await versionOf(file)
    const m = out && /^Python (3\.\S+)/.exec(out)
    return m ? { ok: true, version: m[1] } : { ok: false }
  },
  // The Microsoft Store "python.exe" alias only opens the Store.
  ignore: (file) => /\\Microsoft\\WindowsApps\\/i.test(file),
  commonDirs(env) {
    if (!isWindows) return ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']
    const roots = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Python'), env.ProgramFiles]
    return roots.filter(Boolean).flatMap((r) => subdirs(r!, /^Python3\d+/))
  },
  appExe: (dir) => findAppPython(dir),
  appPathDirs(dir) {
    const py = findAppPython(dir)
    const dirs = [appUvDir(dir), path.join(dir, 'uv-tools', 'bin')]
    if (py) dirs.unshift(...(isWindows ? [path.dirname(py), path.join(path.dirname(py), 'Scripts')] : [path.dirname(py)]))
    return dirs
  },
  appEnv: uvEnv,
  installable: true,
  async install(ctx) {
    const asset = uvAssetFor()
    const base = 'https://github.com/astral-sh/uv/releases/latest/download'
    const sha = shasumFor(await (await get(ctx, `${base}/${asset}.sha256`)).text(), asset)
    if (!sha) throw new Error(`no checksum for ${asset}`)
    const uv = path.join(appUvDir(ctx.dir), exe('uv'))
    await withWorkDir(ctx.dir, async (work) => {
      const archive = path.join(work, asset)
      await downloadVerified(ctx, `${base}/${asset}`, archive, sha, 'uv')
      await unpack(archive, path.join(work, 'x'))
      // Windows zips have uv.exe at the top; the tarballs have a folder.
      const inner = [path.join(work, 'x'), ...subdirs(path.join(work, 'x'), /^uv-/)]
        .find((d) => isFile(path.join(d, exe('uv'))))
      if (!inner) throw new Error('uv archive has no uv executable')
      moveInto(inner, appUvDir(ctx.dir))
    })
    ctx.log('installing Python with uv...\n')
    await runLogged(ctx, uv, ['python', 'install', '--install-dir', appPythonDir(ctx.dir)], {
      env: { ...process.env, ...uvEnv(ctx.dir) },
    })
    if (!findAppPython(ctx.dir)) throw new Error("uv finished but Python isn't in tri-agent's folder")
    ctx.log('✓ Python ready\n')
  },
}

// ── Rust (installed with rustup) ─────────────────────

export const appRustDir = (dir: string) => path.join(dir, 'rust')
const rustEnv = (dir: string) => ({
  RUSTUP_HOME: path.join(appRustDir(dir), 'rustup'),
  CARGO_HOME: path.join(appRustDir(dir), 'cargo'),
})

/** rustup's target triple for this platform. */
export function rustTriple(platform = process.platform, arch = process.arch): string {
  const a = arch === 'arm64' ? 'aarch64' : 'x86_64'
  if (platform === 'win32') return `${a}-pc-windows-msvc`
  if (platform === 'darwin') return `${a}-apple-darwin`
  return `${a}-unknown-linux-gnu`
}

const rust: ToolDef = {
  name: 'Rust',
  cmd: 'cargo',
  async probe(file) {
    const out = await versionOf(file)
    const m = out && /^cargo (\S+)/.exec(out)
    return m ? { ok: true, version: m[1] } : { ok: false }
  },
  commonDirs: (env) => [env.CARGO_HOME ? path.join(env.CARGO_HOME, 'bin') : '', path.join(home(env), '.cargo', 'bin')].filter(Boolean),
  appExe: (dir) => ifFile(path.join(rustEnv(dir).CARGO_HOME, 'bin', exe('cargo'))),
  appPathDirs: (dir) => [path.join(rustEnv(dir).CARGO_HOME, 'bin')],
  appEnv: rustEnv,
  installable: true,
  async install(ctx) {
    const url = `https://static.rust-lang.org/rustup/dist/${rustTriple()}/${exe('rustup-init')}`
    const sha = shasumFor(await (await get(ctx, `${url}.sha256`)).text())
    if (!sha) throw new Error('no checksum for rustup-init')
    await withWorkDir(ctx.dir, async (work) => {
      const init = path.join(work, exe('rustup-init'))
      await downloadVerified(ctx, url, init, sha, 'rustup-init')
      fs.chmodSync(init, 0o755)
      ctx.log('installing the stable Rust toolchain...\n')
      await runLogged(ctx, init, ['-y', '--no-modify-path', '--profile', 'minimal', '--default-toolchain', 'stable'], {
        env: { ...process.env, ...rustEnv(ctx.dir) },
      })
    })
    if (isWindows) ctx.log('note: building Rust on Windows also needs the Visual Studio C++ Build Tools for linking.\n')
    ctx.log('✓ Rust ready\n')
  },
}

export const TOOLS: Record<ToolId, ToolDef> = { node, git, python, rust }
