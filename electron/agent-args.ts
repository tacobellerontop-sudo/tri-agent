// Pure helpers kept free of Electron / child_process imports so they can be unit tested.
import { AGENT_PACKAGES, type AgentId } from './installer'

export type { AgentId }

export function isAgentId(id: string): id is AgentId {
  return Object.prototype.hasOwnProperty.call(AGENT_PACKAGES, id)
}

/**
 * Quote one argument for a cmd.exe command line. Arguments here are model
 * names, session ids and paths: anything with a double quote is refused rather
 * than risk cmd.exe reinterpreting it.
 */
export function quoteCmdArg(arg: string): string {
  if (arg.includes('"')) throw new Error(`argument can't contain a double quote: ${arg}`)
  return /^[A-Za-z0-9_\-+=.,:/\\@]+$/.test(arg) ? arg : `"${arg}"`
}

/**
 * Arguments for `cmd.exe` (spawned with windowsVerbatimArguments) that run a
 * .cmd/.bat shim. `/s /c "..."` makes cmd strip exactly the outer quotes, so
 * a shim path with spaces survives.
 */
export function cmdShimArgs(exePath: string, args: string[]): string[] {
  const line = [exePath, ...args].map(quoteCmdArg).join(' ')
  return ['/d', '/s', '/c', `"${line}"`]
}

/** Split a growing stdout buffer into complete lines (LF only, CR stripped). */
export function splitLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split('\n')
  const rest = parts.pop() ?? ''
  return { lines: parts.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l)), rest }
}
