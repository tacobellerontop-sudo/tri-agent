import { execFileSync } from 'child_process'

/**
 * GUI apps on macOS (and some Linux desktops) don't inherit the PATH from the
 * user's shell profile, so globally installed CLIs (npm -g, nvm, Homebrew) are
 * invisible to `which` and `pty.spawn`. Ask the login shell for its PATH once
 * at startup and merge it in. No-op on Windows.
 */
export function loadShellPath(env: NodeJS.ProcessEnv = process.env): void {
  if (process.platform === 'win32') return
  const shell = env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh')
  const marker = '__TRIAGENT_PATH__'
  try {
    const out = execFileSync(shell, ['-ilc', `printf '${marker}%s${marker}' "$PATH"`], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const shellPath = extractMarked(out, marker)
    if (shellPath) env.PATH = mergePaths(shellPath, env.PATH)
  } catch {
    // Keep the inherited PATH if the shell can't be queried.
  }
}

/** Pull the value printed between two markers (profiles may print banners around it). */
export function extractMarked(output: string, marker: string): string | null {
  const start = output.indexOf(marker)
  if (start === -1) return null
  const end = output.indexOf(marker, start + marker.length)
  if (end === -1) return null
  return output.slice(start + marker.length, end).trim() || null
}

/** Shell entries first, then any inherited entries not already present. */
export function mergePaths(first: string, second = '', sep = ':'): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of [...first.split(sep), ...second.split(sep)]) {
    if (p && !seen.has(p)) { seen.add(p); out.push(p) }
  }
  return out.join(sep)
}
