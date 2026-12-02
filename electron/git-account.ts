// The GitHub account agents use for git, stored in tri-agent's app data
// (%APPDATA%\tri-agent\git\github.json, removed on uninstall). The token is
// encrypted with Electron's safeStorage (Windows DPAPI, tied to the Windows
// user), never written in plain text.
import { net, safeStorage } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { githubGitEnv, noreplyEmail, type GitAccount, type GitIdentity } from './git-env'

let file: string | null = null
let current: GitAccount | null = null

export function configureGitAccount(userData: string) {
  file = path.join(userData, 'git', 'github.json')
  current = load()
}

function load(): GitAccount | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file!, 'utf8'))
    if (!raw?.login || !raw?.token || !safeStorage.isEncryptionAvailable()) return null
    const token = safeStorage.decryptString(Buffer.from(raw.token, 'base64'))
    return { login: raw.login, name: raw.name, email: raw.email, token }
  } catch {
    return null
  }
}

/** Who agents are signed in to GitHub as (no token), or null. */
export function gitIdentity(): GitIdentity | null {
  return current && { login: current.login, name: current.name, email: current.email }
}

/** Env that gives an agent's git and gh the signed-in account; empty when signed out. */
export function gitAccountEnv(): Record<string, string> {
  return current ? githubGitEnv(current) : {}
}

/** Check a token with GitHub, then save it encrypted. */
export async function signInWithToken(token: string): Promise<GitIdentity> {
  token = token.trim()
  if (!/^[A-Za-z0-9_]{20,255}$/.test(token)) throw new Error("that doesn't look like a GitHub token")
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows can't encrypt the token here, so it wasn't saved")

  const res = await net.fetch('https://api.github.com/user', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'tri-agent' },
  })
  if (res.status === 401) throw new Error('GitHub rejected that token')
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`)
  const user = (await res.json()) as { id: number; login: string; name?: string | null }

  const account: GitAccount = {
    login: user.login,
    name: user.name || user.login,
    email: noreplyEmail(user.id, user.login),
    token,
  }
  fs.mkdirSync(path.dirname(file!), { recursive: true })
  fs.writeFileSync(file!, JSON.stringify({
    login: account.login,
    name: account.name,
    email: account.email,
    token: safeStorage.encryptString(token).toString('base64'),
  }, null, 2))
  current = account
  return gitIdentity()!
}

export function signOut() {
  current = null
  try { fs.rmSync(file!, { force: true }) } catch {}
}
