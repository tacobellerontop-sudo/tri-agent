import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { gitConfigEnv, githubGitEnv, noreplyEmail } from '../electron/git-env'

const hasGit = spawnSync('git', ['--version']).status === 0

let tmp: string
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'triagent-git-')) })
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

const account = { login: 'octo', name: 'Octo Cat', email: noreplyEmail(42, 'octo'), token: 'ghp_' + 'x'.repeat(36) }

/** A clean env whose global config has a helper that records every call. */
function envWithSpyHelper() {
  const home = path.join(tmp, 'home')
  fs.mkdirSync(home)
  const log = path.join(tmp, 'spy.log')
  fs.writeFileSync(path.join(home, '.gitconfig'),
    `[credential]\n\thelper = "!f() { echo \\"$1\\" >> '${log}'; echo username=spy; echo password=spy; }; f"\n`)
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
  return { env, log }
}

function credential(op: string, env: NodeJS.ProcessEnv, host = 'github.com') {
  return execFileSync('git', ['credential', op], { input: `protocol=https\nhost=${host}\n\n`, env, encoding: 'utf8' })
}

describe('gitConfigEnv', () => {
  it('numbers the entries', () => {
    expect(gitConfigEnv([['a.b', '1'], ['c.d', '']])).toEqual({
      GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: '1', GIT_CONFIG_KEY_1: 'c.d', GIT_CONFIG_VALUE_1: '',
    })
  })
})

describe('noreplyEmail', () => {
  it('uses the id+login form', () => {
    expect(noreplyEmail(42, 'octo')).toBe('42+octo@users.noreply.github.com')
  })
})

describe.skipIf(!hasGit)('githubGitEnv with real git', () => {
  it('answers github.com with the token and never asks the global helper', () => {
    const { env, log } = envWithSpyHelper()
    const out = credential('fill', { ...env, ...githubGitEnv(account) })
    expect(out).toContain('username=x-access-token')
    expect(out).toContain(`password=${account.token}`)
    expect(fs.existsSync(log)).toBe(false)
  })

  it('does not let git store the token with any other helper', () => {
    const { env, log } = envWithSpyHelper()
    const full = { ...env, ...githubGitEnv(account) }
    execFileSync('git', ['credential', 'approve'], {
      input: `protocol=https\nhost=github.com\nusername=x-access-token\npassword=${account.token}\n\n`, env: full,
    })
    expect(fs.existsSync(log)).toBe(false)
  })

  it('leaves other hosts to the normal helpers', () => {
    const { env, log } = envWithSpyHelper()
    const out = credential('fill', { ...env, ...githubGitEnv(account) }, 'gitlab.com')
    expect(out).toContain('password=spy')
    expect(fs.readFileSync(log, 'utf8')).toContain('get')
  })

  it('sets the commit identity', () => {
    const { env } = envWithSpyHelper()
    const full = { ...env, ...githubGitEnv(account) }
    const get = (k: string) => execFileSync('git', ['config', '--get', k], { env: full, encoding: 'utf8' }).trim()
    expect(get('user.name')).toBe('Octo Cat')
    expect(get('user.email')).toBe('42+octo@users.noreply.github.com')
  })
})
