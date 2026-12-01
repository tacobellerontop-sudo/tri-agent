// Pure helpers kept free of Electron / node-pty imports so they can be unit tested.
import { AGENT_PACKAGES, type AgentId } from './installer'

export type { AgentId }

const isWindows = process.platform === 'win32'

export function isAgentId(id: string): id is AgentId {
  return Object.prototype.hasOwnProperty.call(AGENT_PACKAGES, id)
}

/**
 * What to hand to pty.spawn for a resolved executable. On Windows a .cmd/.bat
 * shim can't be started directly by ConPTY, so it runs through cmd.exe.
 */
export function spawnTarget(
  exePath: string,
  args: string[],
  windows = isWindows,
  comspec = process.env.ComSpec || 'cmd.exe',
): { file: string; args: string[] } {
  if (windows && /\.(cmd|bat)$/i.test(exePath)) {
    return { file: comspec, args: ['/d', '/c', exePath, ...args] }
  }
  return { file: exePath, args }
}

/** CLI arguments for an agent: `--model <m>` unless the model is "default", then any extras. */
export function buildArgs(model: string, extra: string[] = []): string[] {
  return [...(model && model !== 'default' ? ['--model', model] : []), ...extra]
}

