// Types shared by the main process (which finds Node.js and the agent CLIs)
// and the launcher (which shows where each one comes from).
import type { AgentId } from './chat'

export type ToolId = 'node' | 'git' | 'python' | 'rust'
export const TOOL_IDS: ToolId[] = ['node', 'git', 'python', 'rust']

export type Source = 'system' | 'app'
export type SourcePref = Source | 'auto'

export interface Found {
  path: string
  version?: string
}

export interface DepStatus {
  /** Copy found on this PC, outside tri-agent's folder. */
  system: Found | null
  /** tri-agent's own copy. */
  app: Found | null
  /** What the user picked; 'auto' prefers the system copy. */
  preferred: SourcePref
  /** The copy that will be used, or null when the preferred one is missing. */
  active: Source | null
  /** Why a copy that was found can't be used (e.g. Node too old). */
  note?: string
  /**
   * Agents only: the copy in use is an old package the agent no longer ships
   * as (e.g. pi's @mariozechner/pi-coding-agent). Says what to do about it.
   */
  outdated?: string
}

export interface ToolStatus extends DepStatus {
  name: string
  /** Can tri-agent install its own copy on this platform? */
  installable: boolean
}

export interface DepsReport {
  depsDir: string
  tools: Record<ToolId, ToolStatus>
  agents: Record<AgentId, DepStatus>
}

