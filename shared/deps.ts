// Types shared by the main process (which finds Node.js and the agent CLIs)
// and the launcher (which shows where each one comes from).
import type { AgentId } from './chat'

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
}

export interface DepsReport {
  depsDir: string
  node: DepStatus
  git: Found | null
  agents: Record<AgentId, DepStatus>
}

