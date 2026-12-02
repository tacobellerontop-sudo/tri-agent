// The agent CLIs tri-agent knows about. Kept in its own module, free of
// Electron and child_process imports, so tests and pure helpers can use it.

// `pkg` is what we `npm install`; `cmd` is the binary that package puts on PATH.
// The two must agree, otherwise install "succeeds" but detection never sees it.
export const AGENT_PACKAGES = {
  claude:   { pkg: '@anthropic-ai/claude-code',     cmd: 'claude'   },
  opencode: { pkg: 'opencode-ai',                   cmd: 'opencode' },
  pi:       { pkg: '@mariozechner/pi-coding-agent', cmd: 'pi'       },
} as const

export type AgentId = keyof typeof AGENT_PACKAGES

export const AGENT_IDS = Object.keys(AGENT_PACKAGES) as AgentId[]
