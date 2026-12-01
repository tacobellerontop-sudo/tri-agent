import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { AGENT_PACKAGES, buildSandboxEnv } from '../electron/installer'

let tmp: string
let home: string
let userData: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'triagent-'))
  home = path.join(tmp, 'home')
  userData = path.join(tmp, 'userData')
  fs.mkdirSync(home)
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('AGENT_PACKAGES', () => {
  it('defines a package and command for every agent', () => {
    for (const [id, { pkg, cmd }] of Object.entries(AGENT_PACKAGES)) {
      expect(pkg, id).toMatch(/\S/)
      expect(cmd, id).toMatch(/^[a-z0-9-]+$/)
    }
  })
})

describe('buildSandboxEnv', () => {
  it('redirects HOME and USERPROFILE into userData/sandbox/<agent>', () => {
    const env = buildSandboxEnv('claude', userData, { HOME: home, PATH: '/usr/bin' })
    const sandbox = path.join(userData, 'sandbox', 'claude')
    expect(env.HOME).toBe(sandbox)
    expect(env.USERPROFILE).toBe(sandbox)
    expect(env.TRIAGENT_SANDBOX).toBe(sandbox)
    expect(env.PATH).toBe('/usr/bin')
    expect(fs.statSync(sandbox).isDirectory()).toBe(true)
  })

  it('keeps agents isolated from each other', () => {
    const a = buildSandboxEnv('claude', userData, { HOME: home })
    const b = buildSandboxEnv('opencode', userData, { HOME: home })
    expect(a.HOME).not.toBe(b.HOME)
  })

  it('copies .gitconfig without overwriting an existing sandbox copy', () => {
    fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = A\n')
    const env = buildSandboxEnv('pi', userData, { HOME: home })
    const copy = path.join(env.HOME!, '.gitconfig')
    expect(fs.readFileSync(copy, 'utf8')).toContain('name = A')

    fs.writeFileSync(copy, 'edited')
    buildSandboxEnv('pi', userData, { HOME: home })
    expect(fs.readFileSync(copy, 'utf8')).toBe('edited')
  })

  it('links .ssh so git over SSH still finds keys', () => {
    fs.mkdirSync(path.join(home, '.ssh'))
    fs.writeFileSync(path.join(home, '.ssh', 'id_test'), 'key')
    const env = buildSandboxEnv('claude', userData, { HOME: home })
    expect(fs.readFileSync(path.join(env.HOME!, '.ssh', 'id_test'), 'utf8')).toBe('key')
  })

  it('does not mutate the base env', () => {
    const base = { HOME: home }
    buildSandboxEnv('claude', userData, base)
    expect(base.HOME).toBe(home)
  })

  it('rejects unknown agents (no path traversal via the id)', () => {
    expect(() => buildSandboxEnv('../../etc' as never, userData, { HOME: home })).toThrow(/unknown agent/)
  })
})
