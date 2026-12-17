// The agent CLIs tri-agent knows about. Kept in its own module, free of
// Electron and child_process imports, so tests and pure helpers can use it.

// `pkg` is what we `npm install`; `cmd` is the binary that package puts on PATH.
// The two must agree, otherwise install "succeeds" but detection never sees it.
// `legacy` lists packages the agent used to ship as, which put the same
// command on PATH: they're removed before installing `pkg` (npm refuses to
// let two packages own one command) and flagged as outdated in the launcher.
export const AGENT_PACKAGES: Record<'claude' | 'opencode' | 'pi', { pkg: string; cmd: string; legacy?: string[] }> = {
  claude:   { pkg: '@anthropic-ai/claude-code',       cmd: 'claude'   },
  opencode: { pkg: 'opencode-ai',                     cmd: 'opencode' },
  // pi moved to @earendil-works in 2026; the old package is deprecated and
  // stopped at 0.73.
  pi:       { pkg: '@earendil-works/pi-coding-agent', cmd: 'pi', legacy: ['@mariozechner/pi-coding-agent'] },
}

export type AgentId = keyof typeof AGENT_PACKAGES

export const AGENT_IDS = Object.keys(AGENT_PACKAGES) as AgentId[]
