// An adapter speaks one agent CLI's structured protocol (JSON lines over the
// child's stdin/stdout) and turns it into ChatEvents. Adapters are free of
// Electron and child_process so they can be unit tested by feeding lines in.
import type { AgentId, ChatEvent } from '../../shared/chat'

export interface AdapterIO {
  /** Write one JSON message to the agent's stdin. */
  write(msg: unknown): void
  /** Report an event to the UI and the transcript. */
  emit(ev: ChatEvent): void
}

export interface AdapterOptions {
  model: string
  /** Effort / thinking level, if one was picked. */
  effort?: string
  /** Permission mode to start in, if one was picked. */
  mode?: string
  cwd: string
  /** Extra instructions for this session (preset + custom). */
  systemPrompt?: string
  /** The same instructions written to a file, for CLIs that take a path (pi). */
  systemPromptFile?: string
  /**
   * opencode: port and password for the HTTP server `opencode acp` runs
   * beside the ACP connection. Its event stream reports retries and errors
   * that ACP doesn't.
   */
  serverPort?: number
  serverPassword?: string
  /** The agent's own session id (pi: session file) to resume, if any. */
  resume?: string
}

export interface AgentAdapter {
  /** Command-line arguments that put the CLI in its structured mode. */
  args(): string[]
  /** Called once the process is spawned. */
  start(): void
  /** One parsed JSON line from the agent's stdout. */
  handle(msg: any): void
  prompt(text: string): void
  interrupt(): void
  /** The user picked an option on a permission card. */
  answer(requestId: string, optionId: string): void
  /** Switch model for the following turns (live, no restart). */
  setModel(model: string): void
  /** Switch effort / thinking level (live, no restart). */
  setEffort(effort: string): void
  /** Switch permission mode (live, no restart). */
  setMode(mode: string): void
  /** opencode: one event from its server's /event stream. */
  serverEvent?(ev: any): void
}

export type AdapterFactory = (opts: AdapterOptions, io: AdapterIO) => AgentAdapter

export type { AgentId }

/** Flatten the many "content" shapes CLIs use for tool output into text. */
export function contentToText(content: unknown): string {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(contentToText).filter(Boolean).join('\n')
  if (typeof content === 'object') {
    const c = content as Record<string, unknown>
    if (typeof c.text === 'string') return c.text
    if (c.type === 'image') return '[image]'
    if ('content' in c) return contentToText(c.content)
  }
  try { return JSON.stringify(content) } catch { return String(content) }
}

/** One line describing what a tool is about to do, for permission cards. */
export function describeInput(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const o = input as Record<string, unknown>
  for (const k of ['command', 'file_path', 'filePath', 'path', 'url', 'pattern', 'query']) {
    if (typeof o[k] === 'string' && o[k]) return o[k] as string
  }
  try {
    const s = JSON.stringify(input, null, 2)
    // The card scrolls, so only cut what's really long.
    return s.length > 8000 ? s.slice(0, 8000) + '…' : s
  } catch { return undefined }
}
