// Small helpers for finding executables on this machine.
import { execFile } from 'child_process'
import { promisify } from 'util'
import * as fs from 'fs'
import * as path from 'path'

export const execFileAsync = promisify(execFile)
export const isWindows = process.platform === 'win32'

/** Names an executable can have on disk, in order of preference. */
export function exeNames(cmd: string, windows = isWindows): string[] {
  return windows ? [`${cmd}.exe`, `${cmd}.cmd`, `${cmd}.bat`] : [cmd]
}

/** `cmd` with the platform's executable extension (.exe on Windows). */
export const exe = (cmd: string, windows = isWindows) => (windows ? `${cmd}.exe` : cmd)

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

export function isFile(p: string) {
  try { return fs.statSync(p).isFile() } catch { return false }
}

export function firstExisting(dirs: string[], names: string[], exclude?: string): string | null {
  for (const dir of dirs) {
    for (const name of names) {
      const full = path.join(dir, name)
      if ((!exclude || !isInside(full, exclude)) && isFile(full)) return full
    }
  }
  return null
}

/** Every match for `cmd` on PATH, in PATH order. */
export async function onPath(cmd: string): Promise<string[]> {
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
export async function findOnPath(cmd: string, exclude?: string): Promise<string | null> {
  const hits = (await onPath(cmd)).filter((p) => !exclude || !isInside(p, exclude))
  return isWindows ? pickWindowsExecutable(hits) : hits[0] ?? null
}

/** First line of `<exe> --version` (stdout, or stderr for tools that print there), or undefined if it fails. */
export async function versionOf(file: string, args = ['--version']): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, { timeout: 15000, windowsHide: true })
    return (stdout.trim() || stderr.trim()).split(/\r?\n/)[0] || undefined
  } catch {
    return undefined
  }
}

/** Sub-folders of `dir` whose names match `re`, newest-looking (highest sort) first. */
export function subdirs(dir: string, re: RegExp): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && re.test(d.name))
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((n) => path.join(dir, n))
  } catch {
    return []
  }
}
