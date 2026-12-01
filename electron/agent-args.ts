// Pure helpers kept free of Electron / node-pty imports so they can be unit tested.
import { AGENT_PACKAGES, type AgentId } from './installer'

const isWindows = process.platform === 'win32'

export function isAgentId(id: string): id is AgentId {
  return Object.prototype.hasOwnProperty.call(AGENT_PACKAGES, id)
}

/** The executable to spawn for an agent (Windows npm shims are `.cmd` files). */
export function commandFor(agent: AgentId, windows = isWindows): string {
  const { cmd } = AGENT_PACKAGES[agent]
  return windows ? `${cmd}.cmd` : cmd
}

/** CLI arguments for an agent: `--model <m>` unless the model is "default", then any extras. */
export function buildArgs(model: string, extra: string[] = []): string[] {
  return [...(model && model !== 'default' ? ['--model', model] : []), ...extra]
}

