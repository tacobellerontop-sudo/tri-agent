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
  downloadNode,
  exeNames,
  findAppAgent,
  isInside,
  nodeDistFor,
  npmCliFor,
  npmGlobalBinDir,
  parseNodeVersion,
  pickNodeRelease,
  readSettings,
  setPreference,
  shasumFor,
  type FetchLike,
} from '../electron/deps'
import { npmInstallArgs, withPathFirst } from '../electron/installer'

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
    expect(readSettings(path.join(tmp, 'settings.json'))).toEqual({ node: 'system', agents: { claude: 'app' } })

    fs.writeFileSync(path.join(tmp, 'settings.json'), '{"node":"rm -rf","agents":{"claude":"x","pi":"auto"}}')
    expect(readSettings(path.join(tmp, 'settings.json'))).toEqual({ agents: { pi: 'auto' } })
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
  })
})

// Exercises the real download/verify/unpack path against a fake nodejs.org.
describe.skipIf(process.platform === 'win32')('downloadNode', () => {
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
    const exe = await downloadNode(deps, (l) => log.push(l), { fetch: fakeFetch(archive, sha) })
    expect(exe).toBe(path.join(deps, 'node', 'bin', 'node'))
    expect(fs.existsSync(exe)).toBe(true)
    // No leftovers from the download
    expect(fs.readdirSync(deps)).toEqual(['node'])
    expect(log.join('')).toContain('ready')
  })

  it('refuses a download whose checksum does not match', async () => {
    const { archive } = fakeDist()
    const deps = path.join(tmp, 'deps')
    await expect(downloadNode(deps, () => {}, { fetch: fakeFetch(archive, '0'.repeat(64)) })).rejects.toThrow(/checksum/)
    expect(fs.existsSync(path.join(deps, 'node'))).toBe(false)
  })
})
