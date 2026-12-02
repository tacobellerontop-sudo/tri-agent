import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {
  appNpmPrefix,
  chooseSource,
  commonAgentDirs,
  configureDeps,
  defaultDepsDir,
  exeNames,
  findAppAgent,
  isInside,
  npmCliFor,
  npmGlobalBinDir,
  parseNodeVersion,
  readSettings,
  setPreference,
  shasumFor,
  installTool,
  toolEnv,
  toolStatuses,
  type FetchLike,
} from '../electron/deps'
import { npmInstallArgs, withPathFirst } from '../electron/installer'
import { AGENT_IDS } from '../electron/packages'
import {
  TOOLS, appRustDir, findAppPython, installNode, nodeDistFor, pickMinGitAsset, pickNodeRelease, rustTriple, uvAssetFor,
} from '../electron/tools'

let tmp: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'triagent-deps-'))
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('defaultDepsDir', () => {
  it('uses %LOCALAPPDATA%\\tri-agent\\deps on Windows', () => {
    expect(defaultDepsDir('C:\\Users\\U\\AppData\\Roaming\\tri-agent', { LOCALAPPDATA: 'C:\\L' }, true))
      .toBe(path.join('C:\\L', 'tri-agent', 'deps'))
  })

  it('falls back to userData/deps', () => {
    expect(defaultDepsDir('/u', {}, false)).toBe(path.join('/u', 'deps'))
    expect(defaultDepsDir('/u', {}, true)).toBe(path.join('/u', 'deps'))
  })
})

describe('chooseSource', () => {
  it('auto prefers what is already on the PC', () => {
    expect(chooseSource('auto', true, true)).toBe('system')
    expect(chooseSource('auto', false, true)).toBe('app')
    expect(chooseSource('auto', false, false)).toBeNull()
  })

  it('an explicit choice is never swapped for the other copy', () => {
    expect(chooseSource('app', true, false)).toBeNull()
    expect(chooseSource('system', false, true)).toBeNull()
    expect(chooseSource('app', true, true)).toBe('app')
  })
})

describe('parseNodeVersion', () => {
  it('reads node --version output', () => {
    expect(parseNodeVersion('v22.11.0\n')).toEqual({ major: 22, minor: 11, patch: 0 })
    expect(parseNodeVersion('garbage')).toBeNull()
  })
})

describe('paths', () => {
  it('finds npm-cli.js next to node', () => {
    expect(npmCliFor(path.join('nodedir', 'node.exe'), true)).toBe(path.join('nodedir', 'node_modules', 'npm', 'bin', 'npm-cli.js'))
    expect(npmCliFor('/opt/node/bin/node', false)).toBe(path.join('/opt/node/lib/node_modules/npm/bin/npm-cli.js'))
  })

  it('isInside compares case-insensitively on Windows only', () => {
    expect(isInside('/a/b/c', '/a/b', false)).toBe(true)
    expect(isInside('/a/bc', '/a/b', false)).toBe(false)
    expect(isInside('/A/B/c', '/a/b', true)).toBe(true)
    expect(isInside('/A/B/c', '/a/b', false)).toBe(false)
  })

  it('lists where each CLI\'s own installer puts it', () => {
    const env = { USERPROFILE: 'C:\\Users\\U', APPDATA: 'C:\\Users\\U\\AppData\\Roaming' }
    expect(commonAgentDirs('claude', env, true)).toContain(path.join('C:\\Users\\U', '.local', 'bin'))
    expect(commonAgentDirs('opencode', env, true)).toContain(path.join('C:\\Users\\U', '.opencode', 'bin'))
    expect(commonAgentDirs('pi', env, true)).toContain(path.join('C:\\Users\\U\\AppData\\Roaming', 'npm'))
  })

  it('prefers .exe, then .cmd on Windows', () => {
    expect(exeNames('pi', true)).toEqual(['pi.exe', 'pi.cmd', 'pi.bat'])
    expect(exeNames('pi', false)).toEqual(['pi'])
  })
})

describe('npmInstallArgs', () => {
  it('installs into tri-agent\'s folder with its own cache', () => {
    const args = npmInstallArgs('opencode-ai', '/deps')
    expect(args).toEqual(expect.arrayContaining(['install', '--global', 'opencode-ai']))
    expect(args[args.indexOf('--prefix') + 1]).toBe(path.join('/deps', 'npm'))
    expect(args[args.indexOf('--cache') + 1]).toBe(path.join('/deps', 'npm-cache'))
  })
})

describe('withPathFirst', () => {
  it('prepends to whichever PATH key exists, without mutating', () => {
    const base = { Path: 'C:\\Windows' }
    const env = withPathFirst(base, ['C:\\a', 'C:\\b', 'C:\\a'])
    expect(env.Path).toBe(['C:\\a', 'C:\\b', 'C:\\Windows'].join(path.delimiter))
    expect(env.PATH).toBeUndefined()
    expect(base.Path).toBe('C:\\Windows')
  })
})

describe('findAppAgent', () => {
  it('only sees copies in tri-agent\'s npm prefix', () => {
    expect(findAppAgent('pi', tmp)).toBeNull()
    const bin = npmGlobalBinDir(appNpmPrefix(tmp))
    fs.mkdirSync(bin, { recursive: true })
    const name = exeNames('pi')[process.platform === 'win32' ? 1 : 0]
    fs.writeFileSync(path.join(bin, name), '')
    expect(findAppAgent('pi', tmp)?.path).toBe(path.join(bin, name))
  })
})

describe('settings', () => {
  it('saves per-dependency choices and ignores junk', () => {
    configureDeps(tmp)
    setPreference('claude', 'app')
    setPreference('node', 'system')
    setPreference('rust', 'app')
    expect(readSettings(path.join(tmp, 'settings.json'))).toEqual({ tools: { node: 'system', rust: 'app' }, agents: { claude: 'app' } })

    fs.writeFileSync(path.join(tmp, 'settings.json'), '{"tools":{"node":"rm -rf","evil":"app"},"agents":{"claude":"x","pi":"auto"}}')
    expect(readSettings(path.join(tmp, 'settings.json'))).toEqual({ tools: {}, agents: { pi: 'auto' } })
    expect(() => setPreference('../x' as never, 'app')).toThrow()
  })
})

describe('Node.js release picking', () => {
  const index = [
    { version: 'v27.0.0', files: ['win-x64-zip', 'linux-x64'], lts: false as const },
    { version: 'v24.12.0', files: ['linux-x64'], lts: 'Krypton' },
    { version: 'v24.11.0', files: ['win-x64-zip', 'linux-x64'], lts: 'Krypton' },
  ]

  it('takes the newest LTS that has a build for the platform', () => {
    expect(pickNodeRelease(index, 'win32', 'x64')?.version).toBe('v24.11.0')
    expect(pickNodeRelease(index, 'linux', 'x64')?.version).toBe('v24.12.0')
    expect(pickNodeRelease(index, 'win32', 'arm64')).toBeNull()
  })

  it('names the Windows zip', () => {
    expect(nodeDistFor('v24.11.0', 'win32', 'x64')).toEqual({
      key: 'win-x64-zip', file: 'node-v24.11.0-win-x64.zip', root: 'node-v24.11.0-win-x64',
    })
  })

  it('reads SHASUMS256.txt', () => {
    const a = 'a'.repeat(64)
    const b = 'B'.repeat(64)
    const sums = `${a}  node-v1.0.0.tar.gz\n${b}  node-v1.0.0-win-x64.zip\n`
    expect(shasumFor(sums, 'node-v1.0.0-win-x64.zip')).toBe('b'.repeat(64))
    expect(shasumFor(sums, 'nope.zip')).toBeNull()
    // rustup's .sha256 format, and uv's
    expect(shasumFor(`${a} *./rustup-init\n`)).toBe(a)
    expect(shasumFor(`${a}  uv-x86_64-pc-windows-msvc.zip\n`, 'uv-x86_64-pc-windows-msvc.zip')).toBe(a)
  })
})

// Exercises the real download/verify/unpack path against a fake nodejs.org.
describe.skipIf(process.platform === 'win32')('installNode', () => {
  const version = 'v24.11.0'
  const dist = nodeDistFor(version)

  function fakeDist(): { archive: Buffer } {
    const src = path.join(tmp, 'src')
    const bin = path.join(src, dist.root, 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\necho v24.11.0\n', { mode: 0o755 })
    const archive = path.join(tmp, dist.file)
    execFileSync('tar', ['-cJf', archive, '-C', src, dist.root])
    return { archive: fs.readFileSync(archive) }
  }

  function fakeFetch(archive: Buffer, sha: string): FetchLike {
    return async (url) => {
      if (url.endsWith('/index.json')) {
        return new Response(JSON.stringify([{ version, files: [dist.key], lts: 'Krypton' }]))
      }
      if (url.endsWith('/SHASUMS256.txt')) return new Response(`${sha}  ${dist.file}\n`)
      if (url.endsWith(`/${dist.file}`)) {
        return new Response(new Uint8Array(archive), { headers: { 'content-length': String(archive.length) } })
      }
      return new Response('not found', { status: 404 })
    }
  }

  it('unpacks a verified download into deps/node', async () => {
    const { archive } = fakeDist()
    const sha = createHash('sha256').update(archive).digest('hex')
    const deps = path.join(tmp, 'deps')
    const log: string[] = []
    const exe = await installNode({ dir: deps, log: (l) => log.push(l), fetch: fakeFetch(archive, sha) })
    expect(exe).toBe(path.join(deps, 'node', 'bin', 'node'))
    expect(fs.existsSync(exe)).toBe(true)
    // No leftovers from the download
    expect(fs.readdirSync(deps)).toEqual(['node'])
    expect(log.join('')).toContain('ready')
  })

  it('refuses a download whose checksum does not match', async () => {
    const { archive } = fakeDist()
    const deps = path.join(tmp, 'deps')
    await expect(installNode({ dir: deps, log: () => {}, fetch: fakeFetch(archive, '0'.repeat(64)) })).rejects.toThrow(/checksum/)
    expect(fs.existsSync(path.join(deps, 'node'))).toBe(false)
  })
})

describe('tool definitions', () => {
  it('picks the 64-bit MinGit zip, not busybox or 32-bit', () => {
    const assets = ['MinGit-2.47.1-32-bit.zip', 'MinGit-2.47.1-busybox-64-bit.zip', 'MinGit-2.47.1-64-bit.zip', 'MinGit-2.47.1-arm64.zip']
      .map((name) => ({ name, browser_download_url: `https://x/${name}`, digest: null }))
    expect(pickMinGitAsset(assets, 'x64')?.name).toBe('MinGit-2.47.1-64-bit.zip')
    expect(pickMinGitAsset(assets, 'arm64')?.name).toBe('MinGit-2.47.1-arm64.zip')
  })

  it('names uv and rustup downloads per platform', () => {
    expect(uvAssetFor('win32', 'x64')).toBe('uv-x86_64-pc-windows-msvc.zip')
    expect(uvAssetFor('linux', 'arm64')).toBe('uv-aarch64-unknown-linux-gnu.tar.gz')
    expect(rustTriple('win32', 'x64')).toBe('x86_64-pc-windows-msvc')
  })

  it('ignores the Microsoft Store python stub', () => {
    expect(TOOLS.python.ignore!('C:\\Users\\U\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe')).toBe(true)
    expect(TOOLS.python.ignore!('C:\\Python313\\python.exe')).toBe(false)
  })

  it('keeps private copies\' homes and caches inside the deps folder', () => {
    for (const id of Object.keys(TOOLS) as (keyof typeof TOOLS)[]) {
      for (const v of Object.values(TOOLS[id].appEnv(tmp))) {
        if (path.isAbsolute(v)) expect(isInside(v, tmp), `${id}: ${v}`).toBe(true)
      }
      for (const d of TOOLS[id].appPathDirs(tmp)) expect(isInside(d, tmp), `${id}: ${d}`).toBe(true)
    }
  })

  it('finds the newest uv-managed python', () => {
    const win = process.platform === 'win32'
    for (const v of ['cpython-3.12.8-x', 'cpython-3.13.1-x']) {
      const d = path.join(tmp, 'python', v, win ? '' : 'bin')
      fs.mkdirSync(d, { recursive: true })
      fs.writeFileSync(path.join(d, win ? 'python.exe' : 'python3'), '')
    }
    expect(findAppPython(tmp)).toContain('cpython-3.13.1-x')
  })
})

describe('toolEnv', () => {
  const st = (active: 'system' | 'app' | null, sys?: string) => ({
    system: sys ? { path: sys } : null, app: null, preferred: 'auto' as const, active, name: '', installable: true,
  })

  it('adds private copies with their env, and system copies by folder', () => {
    const tools = { node: st('system', path.join('/opt/node/bin', 'node')), git: st(null), python: st(null), rust: st('app') }
    const { pathDirs, env } = toolEnv(tools, tmp)
    expect(pathDirs).toEqual([path.join('/opt/node/bin'), path.join(appRustDir(tmp), 'cargo', 'bin')])
    expect(env.CARGO_HOME).toBe(path.join(appRustDir(tmp), 'cargo'))
    expect(env.RUSTUP_HOME).toBe(path.join(appRustDir(tmp), 'rustup'))
    expect(env.npm_config_cache).toBeUndefined()
  })
})

// Python and Rust installs against fake download servers and fake installers
// (shell scripts standing in for uv and rustup-init).
describe.skipIf(process.platform === 'win32')('private Python and Rust installs', () => {
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
  const serve = (files: Record<string, Buffer | string>): FetchLike => async (url) => {
    const key = Object.keys(files).find((k) => url.endsWith(k))
    return key ? new Response(typeof files[key] === 'string' ? files[key] : new Uint8Array(files[key] as Buffer)) : new Response('', { status: 404 })
  }

  it('installs uv, then Python through it, all inside the deps folder', async () => {
    const asset = uvAssetFor()
    const root = asset.replace(/\.tar\.gz$/, '')
    const src = path.join(tmp, 'src')
    fs.mkdirSync(path.join(src, root), { recursive: true })
    // Fake uv: `uv python install --install-dir DIR` creates a CPython there.
    fs.writeFileSync(path.join(src, root, 'uv'), [
      '#!/bin/sh',
      'test "$UV_CACHE_DIR" != "" || exit 3',
      'mkdir -p "$4/cpython-3.13.1-test/bin" && printf "#!/bin/sh\\necho Python 3.13.1\\n" > "$4/cpython-3.13.1-test/bin/python3"',
      'chmod +x "$4/cpython-3.13.1-test/bin/python3"',
    ].join('\n'), { mode: 0o755 })
    const tgz = path.join(tmp, asset)
    execFileSync('tar', ['-czf', tgz, '-C', src, root])
    const archive = fs.readFileSync(tgz)

    const deps = path.join(tmp, 'deps')
    configureDeps(deps)
    await installTool('python', () => {}, undefined, serve({ [`${asset}.sha256`]: `${sha(archive)}  ${asset}\n`, [asset]: archive }))
    expect(findAppPython(deps)).toBe(path.join(deps, 'python', 'cpython-3.13.1-test', 'bin', 'python3'))
    expect(fs.existsSync(path.join(deps, 'uv', 'uv'))).toBe(true)
    const tools = await toolStatuses()
    expect(tools.python.app?.version).toBe('3.13.1')
  })

  it('runs rustup-init with RUSTUP_HOME and CARGO_HOME in the deps folder', async () => {
    const init = Buffer.from([
      '#!/bin/sh',
      'case "$*" in *--no-modify-path*) ;; *) exit 4;; esac',
      'mkdir -p "$CARGO_HOME/bin" "$RUSTUP_HOME"',
      'printf "#!/bin/sh\\necho cargo 1.90.0\\n" > "$CARGO_HOME/bin/cargo" && chmod +x "$CARGO_HOME/bin/cargo"',
    ].join('\n'))
    const deps = path.join(tmp, 'deps')
    configureDeps(deps)
    await installTool('rust', () => {}, undefined, serve({ 'rustup-init.sha256': `${sha(init)} *./rustup-init\n`, 'rustup-init': init }))
    expect(fs.existsSync(path.join(deps, 'rust', 'cargo', 'bin', 'cargo'))).toBe(true)
    expect(fs.existsSync(path.join(deps, 'rust', 'rustup'))).toBe(true)
    expect((await toolStatuses()).rust.app?.version).toBe('1.90.0')
  })

  it('cleans up after a failed installer', async () => {
    const init = Buffer.from('#!/bin/sh\nexit 1\n')
    const deps = path.join(tmp, 'deps')
    configureDeps(deps)
    await expect(installTool('rust', () => {}, undefined, serve({ 'rustup-init.sha256': `${sha(init)} *./rustup-init\n`, 'rustup-init': init })))
      .rejects.toThrow(/exited with code 1/)
    expect(fs.readdirSync(deps).filter((n) => n.startsWith('.download-'))).toEqual([])
  })
})

describe('uninstaller', () => {
  it('unlinks every agent\'s .ssh junction before deleting app data', () => {
    const nsh = fs.readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8')
    for (const id of AGENT_IDS) expect(nsh).toContain(`RMDir "$APPDATA\\tri-agent\\sandbox\\${id}\\.ssh"`)
    expect(nsh.indexOf('sandbox')).toBeLessThan(nsh.indexOf('RMDir /r'))
  })
})

describe('hasNpm', () => {
  it('only counts a Node.js install that ships npm', async () => {
    const { hasNpm } = await import('../electron/tools')
    const dir = path.join(tmp, 'nodejs')
    fs.mkdirSync(dir)
    const node = path.join(dir, 'node.exe')
    expect(hasNpm(node, true)).toBe(false)
    fs.writeFileSync(path.join(dir, 'npm.cmd'), '')
    expect(hasNpm(node, true)).toBe(true)
  })
})
