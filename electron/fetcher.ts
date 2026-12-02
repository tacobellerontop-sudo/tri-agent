// Downloading, verifying, unpacking and running installers for tri-agent's
// private tool copies.
import { spawn } from 'child_process'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { execFileAsync, isWindows } from './probe'

export type FetchLike = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>
export type Log = (line: string) => void

export interface InstallCtx {
  /** tri-agent's dependency folder. */
  dir: string
  log: Log
  signal?: AbortSignal
  fetch?: FetchLike
}

export async function get(ctx: InstallCtx, url: string, headers?: Record<string, string>): Promise<Response> {
  const doFetch = ctx.fetch ?? (globalThis.fetch as FetchLike)
  const res = await doFetch(url, { signal: ctx.signal, headers })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res
}

/** The sha256 for `file` from a SHASUMS256-style body, or the first hash if the body names no file. */
export function shasumFor(shasums: string, file?: string): string | null {
  for (const line of shasums.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})(?:\s+\*?(?:\.\/)?(.+))?$/i.exec(line.trim())
    if (!m) continue
    if (!file || !m[2] || m[2] === file) return m[1].toLowerCase()
  }
  return null
}

/** Download `url` to `dest`, checking its sha256. Logs progress every 10%. */
export async function downloadVerified(ctx: InstallCtx, url: string, dest: string, sha256: string, label: string) {
  ctx.log(`downloading ${label}...\n`)
  const res = await get(ctx, url)
  const total = Number(res.headers.get('content-length')) || 0
  const hash = createHash('sha256')
  const out = fs.createWriteStream(dest)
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
      if (pct > shown) { shown = pct; ctx.log(`  ${pct}%\n`) }
    }
  } finally {
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())))
  }
  if (hash.digest('hex') !== sha256.toLowerCase()) {
    fs.rmSync(dest, { force: true })
    throw new Error(`${label} download failed its checksum; try again`)
  }
}

/** Unpack a .zip, .tar.gz or .tar.xz into `into`. */
export async function unpack(archive: string, into: string) {
  fs.mkdirSync(into, { recursive: true })
  if (!isWindows) {
    if (/\.zip$/i.test(archive)) await execFileAsync('unzip', ['-q', archive, '-d', into])
    else await execFileAsync('tar', ['-xf', archive, '-C', into])
    return
  }
  // Windows 10 1803+ ships bsdtar, which reads zip and tar. Fall back to PowerShell for zip.
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  try {
    await execFileAsync(tar, ['-xf', archive, '-C', into], { windowsHide: true, timeout: 10 * 60_000 })
  } catch (err) {
    if (!/\.zip$/i.test(archive)) throw err
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`
    await execFileAsync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `Expand-Archive -LiteralPath ${q(archive)} -DestinationPath ${q(into)} -Force`,
    ], { windowsHide: true, timeout: 10 * 60_000 })
  }
}

/** A scratch folder inside the deps folder (same drive, so renames work), removed afterwards. */
export async function withWorkDir<T>(dir: string, fn: (work: string) => Promise<T>): Promise<T> {
  fs.mkdirSync(dir, { recursive: true })
  const work = fs.mkdtempSync(path.join(dir, '.download-'))
  try {
    return await fn(work)
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

/** Replace `target` with `from` (a folder in the same deps folder). */
export function moveInto(from: string, target: string) {
  fs.rmSync(target, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.renameSync(from, target)
}

/**
 * Run a program, streaming its output to the log. Rejects on a non-zero exit.
 * Aborting the signal kills it (the whole tree on Windows).
 */
export async function runLogged(
  ctx: InstallCtx,
  file: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; cwd?: string; shell?: boolean } = {},
): Promise<void> {
  // A just-downloaded installer can briefly be "busy" (ETXTBSY) on Linux when
  // another process forked while its write handle was open. Retry a few times.
  for (let attempt = 0; ; attempt++) {
    try {
      return await runOnce(ctx, file, args, opts)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ETXTBSY' || attempt >= 5) throw err
      await new Promise((r) => setTimeout(r, 100 * (attempt + 1)))
    }
  }
}

function runOnce(
  ctx: InstallCtx,
  file: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; cwd?: string; shell?: boolean },
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ctx.signal?.aborted) return reject(new Error('cancelled'))
    const proc = spawn(file, args, { stdio: 'pipe', windowsHide: true, ...opts })
    const onAbort = () => {
      if (!proc.pid) return
      if (isWindows) spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {})
      else try { proc.kill() } catch {}
    }
    ctx.signal?.addEventListener('abort', onAbort, { once: true })
    proc.stdout?.on('data', (d: Buffer) => ctx.log(d.toString()))
    proc.stderr?.on('data', (d: Buffer) => ctx.log(d.toString()))
    proc.on('error', (err) => {
      ctx.signal?.removeEventListener('abort', onAbort)
      reject(err)
    })
    proc.on('close', (code) => {
      ctx.signal?.removeEventListener('abort', onAbort)
      if (ctx.signal?.aborted) reject(new Error('cancelled'))
      else if (code === 0) resolve()
      else reject(new Error(`${path.basename(file)} exited with code ${code}`))
    })
  })
}
