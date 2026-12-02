// Git sign-in for agents, kept inside tri-agent.
//
// Nothing is written to the user's git config or to Windows Credential
// Manager. Instead, each agent process gets the sign-in through its
// environment:
//   - GIT_CONFIG_COUNT/KEY_n/VALUE_n (git 2.31+) inject config at the highest
//     precedence for that process only: commit identity, and a credential
//     helper for https://github.com that first clears any helpers from the
//     system/global config (so Git Credential Manager is neither asked nor
//     told to store the token) and then answers with the token.
//   - GH_TOKEN, so the GitHub CLI works too.
// Pure functions only, so this can be unit tested without Electron.

export interface GitIdentity {
  login: string
  name?: string
  email?: string
}

export interface GitAccount extends GitIdentity {
  token: string
}

/**
 * Credential helper run by git's sh. It only answers `get`; `store`/`erase`
 * are no-ops, so git never persists the token anywhere.
 */
export const TOKEN_HELPER =
  '!f() { test "$1" = get && echo "username=x-access-token" && echo "password=$TRIAGENT_GIT_TOKEN"; }; f'

/** Env vars that make git read `entries` as command-line (-c) config. */
export function gitConfigEnv(entries: [string, string][]): Record<string, string> {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(entries.length) }
  entries.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k
    env[`GIT_CONFIG_VALUE_${i}`] = v
  })
  return env
}

/** Env for an agent process signed in to GitHub as `account`. */
export function githubGitEnv(account: GitAccount): Record<string, string> {
  const entries: [string, string][] = [
    ['credential.https://github.com.helper', ''], // reset helpers from system/global config
    ['credential.https://github.com.helper', TOKEN_HELPER],
    ['credential.https://github.com.username', 'x-access-token'],
  ]
  if (account.name) entries.push(['user.name', account.name])
  if (account.email) entries.push(['user.email', account.email])
  return {
    ...gitConfigEnv(entries),
    TRIAGENT_GIT_TOKEN: account.token,
    GH_TOKEN: account.token,
  }
}

/** GitHub's noreply address for a user, so commits don't expose a real email. */
export function noreplyEmail(id: number, login: string): string {
  return `${id}+${login}@users.noreply.github.com`
}

/** Link that opens GitHub's "new token" page with the scopes agents need pre-ticked. */
export const NEW_TOKEN_URL =
  'https://github.com/settings/tokens/new?description=tri-agent&scopes=repo,workflow,read:org'
