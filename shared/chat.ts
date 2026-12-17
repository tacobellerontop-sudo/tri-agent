// Types and the transcript reducer shared by the Electron main process (which
// persists conversations) and the renderer (which draws them). Every agent
// adapter translates its CLI's own protocol into these ChatEvents, so the UI
// never needs to know which agent it is talking to.

export type AgentId = 'claude' | 'opencode' | 'pi'

export type ToolStatus = 'running' | 'done' | 'error'

export type SteerKind = 'live' | 'queued'

/**
 * What happens to a message sent while the agent is working: claude and pi
 * take it into the running turn; opencode (ACP) can't, so it waits for the
 * turn to end.
 */
export const STEERING: Record<AgentId, SteerKind> = { claude: 'live', pi: 'live', opencode: 'queued' }

export interface PermissionOption {
  id: string
  label: string
  /** Drives the button style. */
  kind: 'allow' | 'allow-always' | 'deny' | 'neutral'
}

/** One choice of a question the agent asks the user. */
export interface QuestionOption {
  label: string
  description?: string
}

/** A question the agent asks the user (claude's AskUserQuestion, pi's input dialogs). */
export interface Question {
  question: string
  /** Short tag shown above the question, e.g. "Auth method". */
  header?: string
  /** May be empty: then the only answer is free text. */
  options: QuestionOption[]
  multiSelect?: boolean
}

/** Answers to a question card travel as an option id with this prefix + JSON. */
const ANSWERS_PREFIX = 'answers:'

/** Encode answers (question text to answer) as the option id sent back to the adapter. */
export function encodeAnswers(answers: Record<string, string>): string {
  return ANSWERS_PREFIX + JSON.stringify(answers)
}

/** Decode an option id made by encodeAnswers, or null if it isn't one. */
export function decodeAnswers(optionId: string): Record<string, string> | null {
  if (!optionId.startsWith(ANSWERS_PREFIX)) return null
  try {
    const v = JSON.parse(optionId.slice(ANSWERS_PREFIX.length))
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const out: Record<string, string> = {}
    for (const [k, a] of Object.entries(v)) out[k] = String(a)
    return out
  } catch { return null }
}

/** One model the agent says it can use, as shown in the model picker. */
export interface ModelOption {
  /** What the agent takes to switch to it (claude alias, provider/model id...). */
  id: string
  label: string
  /** Heading in the picker, e.g. the provider. */
  group?: string
  description?: string
  contextWindow?: number
  /** Effort / thinking levels this model accepts; empty or unset means none. */
  efforts?: string[]
}

/** A permission mode: how much the agent may do without asking. */
export interface PermissionModeOption {
  id: string
  label: string
  description: string
  /** Lets the agent run anything unasked; the picker asks before switching. */
  danger?: boolean
}

/** One plan rate-limit window, e.g. Claude's 5-hour or weekly limit. */
export interface UsageLimit {
  id: string
  label: string
  /** Percent used, 0-100; null when the agent doesn't know. */
  percent: number | null
  /** ISO time the window resets. */
  resetsAt?: string | null
}

/** Usage as far as the agent reports it. Fields left out keep their last value. */
export interface UsageInfo {
  context?: { used: number; max: number }
  costUsd?: number
  /** Subscription plan name (claude: pro, max...), or null for API-key use. */
  plan?: string | null
  limits?: UsageLimit[]
  /** A limit was hit or is close, in the agent's words. */
  warning?: string | null
}

export interface PlanEntry {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export type ChatItem =
  | {
      kind: 'user'
      id: string
      text: string
      /** Sent while the agent was working: steered the running turn (live) or waited for it to end (queued). */
      steer?: SteerKind
    }
  | { kind: 'assistant'; id: string; text: string }
  | { kind: 'thinking'; id: string; text: string }
  | {
      kind: 'tool'
      id: string
      toolId: string
      name: string
      title?: string
      input?: unknown
      status: ToolStatus
      output?: string
    }
  | {
      kind: 'permission'
      id: string
      requestId: string
      title: string
      detail?: string
      /** Render the detail as markdown (e.g. a plan) instead of plain text. */
      markdown?: boolean
      options: PermissionOption[]
      /** Set when the card asks questions rather than for permission. */
      questions?: Question[]
      /** Label of the option picked, or "cancelled"; unset while waiting. */
      resolved?: string
    }
  | { kind: 'plan'; id: string; entries: PlanEntry[] }
  | { kind: 'notice'; id: string; level: 'error' | 'info'; text: string; auth?: boolean }

export type ChatEvent =
  | { type: 'user'; text: string; steer?: SteerKind }
  /** Assistant text delta. newBlock starts a new bubble even if the last item is text. */
  | { type: 'text'; text: string; newBlock?: boolean }
  | { type: 'thinking'; text: string; newBlock?: boolean }
  /** Upsert of a tool call by toolId. Fields left out keep their value. */
  | {
      type: 'tool'
      toolId: string
      name?: string
      title?: string
      input?: unknown
      status?: ToolStatus
      output?: string
    }
  | { type: 'permission'; requestId: string; title: string; detail?: string; markdown?: boolean; options: PermissionOption[]; questions?: Question[] }
  | { type: 'permission-resolved'; requestId: string; choice: string }
  | { type: 'plan'; entries: PlanEntry[] }
  | { type: 'notice'; level: 'error' | 'info'; text: string; auth?: boolean }
  // State changes that don't add transcript items:
  /** The models the agent offers, and which one (and effort level) is in use. */
  | { type: 'models'; models: ModelOption[]; current?: string; effort?: string }
  /** The model or effort level in use changed. */
  | { type: 'model'; model?: string; effort?: string }
  | { type: 'title'; title: string }
  /** The permission modes the agent supports, and the one in use. */
  | { type: 'modes'; modes: PermissionModeOption[]; current: string }
  | { type: 'mode'; mode: string }
  /** Who the agent is signed in as; label null means not signed in (or unknown). */
  | { type: 'account'; label: string | null; detail?: string }
  | { type: 'usage'; usage: UsageInfo }
  | { type: 'busy'; busy: boolean }
  | { type: 'session'; sessionId: string }
  | { type: 'exit'; code: number | null }

export interface ConversationMeta {
  id: string
  agent: AgentId
  model: string
  folder: string
  title: string
  /** Set once the user renames the chat, so the first message no longer names it. */
  customTitle?: boolean
  /** Effort / thinking level picked in the chat, if any. */
  effort?: string
  /** Permission mode picked in the chat, if any. */
  permissionMode?: string
  /** Selected instruction preset id, if any. */
  promptPreset?: string
  /** Custom instructions appended to the preset for this chat. */
  systemPrompt?: string
  /** The agent CLI's own session id (or pi session file), used to resume. */
  nativeSessionId?: string
  createdAt: number
  updatedAt: number
}

export interface Conversation {
  meta: ConversationMeta
  items: ChatItem[]
}

/** Deterministic id so main and renderer agree without coordinating. */
const nextId = (items: ChatItem[], kind: string) => `${kind}-${items.length}`

function replaceAt<T>(arr: T[], i: number, v: T): T[] {
  const out = arr.slice()
  out[i] = v
  return out
}

/**
 * Apply one event to a transcript. Pure: returns a new array (or the same one
 * when the event doesn't touch the transcript).
 */
export function applyEvent(items: ChatItem[], ev: ChatEvent): ChatItem[] {
  switch (ev.type) {
    case 'user':
      return [...items, { kind: 'user', id: nextId(items, 'user'), text: ev.text, ...(ev.steer ? { steer: ev.steer } : {}) }]

    case 'text':
    case 'thinking': {
      if (!ev.text) return items
      const kind = ev.type === 'text' ? 'assistant' : 'thinking'
      const last = items[items.length - 1]
      if (!ev.newBlock && last && last.kind === kind) {
        return replaceAt(items, items.length - 1, { ...last, text: last.text + ev.text })
      }
      // A new text block right after another one of the same kind gets a gap,
      // so two blocks don't run together into one sentence.
      if (last && last.kind === kind && ev.newBlock) {
        return replaceAt(items, items.length - 1, { ...last, text: last.text + '\n\n' + ev.text })
      }
      return [...items, { kind, id: nextId(items, kind), text: ev.text }]
    }

    case 'tool': {
      const i = findLastIndex(items, (it) => it.kind === 'tool' && it.toolId === ev.toolId)
      if (i < 0) {
        return [
          ...items,
          {
            kind: 'tool',
            id: nextId(items, 'tool'),
            toolId: ev.toolId,
            name: ev.name ?? 'tool',
            title: ev.title,
            input: ev.input,
            status: ev.status ?? 'running',
            output: ev.output,
          },
        ]
      }
      const cur = items[i] as Extract<ChatItem, { kind: 'tool' }>
      return replaceAt(items, i, {
        ...cur,
        name: ev.name ?? cur.name,
        title: ev.title ?? cur.title,
        input: ev.input ?? cur.input,
        status: ev.status ?? cur.status,
        output: ev.output ?? cur.output,
      })
    }

    case 'permission':
      return [
        ...items,
        {
          kind: 'permission',
          id: nextId(items, 'permission'),
          requestId: ev.requestId,
          title: ev.title,
          detail: ev.detail,
          ...(ev.markdown ? { markdown: true } : {}),
          options: ev.options,
          ...(ev.questions?.length ? { questions: ev.questions } : {}),
        },
      ]

    case 'permission-resolved': {
      const i = findLastIndex(items, (it) => it.kind === 'permission' && it.requestId === ev.requestId)
      if (i < 0) return items
      const cur = items[i] as Extract<ChatItem, { kind: 'permission' }>
      if (cur.resolved) return items
      return replaceAt(items, i, { ...cur, resolved: ev.choice })
    }

    case 'plan': {
      // Agents resend the whole plan on each change: keep one plan card per run
      // of tool activity by replacing the latest plan if nothing user-facing
      // came after it.
      const last = items[items.length - 1]
      if (last && last.kind === 'plan') return replaceAt(items, items.length - 1, { ...last, entries: ev.entries })
      return [...items, { kind: 'plan', id: nextId(items, 'plan'), entries: ev.entries }]
    }

    case 'notice':
      return [...items, { kind: 'notice', id: nextId(items, 'notice'), level: ev.level, text: ev.text, auth: ev.auth }]

    default:
      return items
  }
}

/**
 * When a transcript is reopened the old process is gone, so tools still
 * "running" and permission prompts still open can never finish. Close them.
 */
export function settleTranscript(items: ChatItem[]): ChatItem[] {
  let changed = false
  const out = items.map((it) => {
    if (it.kind === 'tool' && it.status === 'running') {
      changed = true
      return { ...it, status: 'error' as const, output: it.output ?? 'interrupted' }
    }
    if (it.kind === 'permission' && !it.resolved) {
      changed = true
      return { ...it, resolved: 'cancelled' }
    }
    return it
  })
  return changed ? out : items
}

/** A short title for the history sidebar, from the first user message. */
export function titleFrom(text: string, max = 60): string {
  const one = text.replace(/\s+/g, ' ').trim()
  if (!one) return 'New chat'
  return one.length > max ? one.slice(0, max - 1).trimEnd() + '…' : one
}

/** Errors that mean "sign in first", across all three CLIs' wording. */
export function looksLikeAuthError(text: string): boolean {
  return /(\/login|not logged in|log ?in (?:again|first|required)|please (?:log|sign) ?in|invalid (?:api|x-api)[ -]?key|api key (?:is )?(?:missing|invalid|not (?:set|found))|no api key|authentication[_ ](?:failed|error|required)|unauthori[sz]ed|\b401\b|oauth token (?:has )?expired|credentials? (?:are |is )?(?:missing|invalid|expired)|security token included in the request is invalid|auth[_ ]required)/i.test(
    text,
  )
}

function findLastIndex<T>(arr: T[], pred: (v: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i])) return i
  return -1
}

/** Merge a usage update into what's known so far. Limits merge by id. */
export function mergeUsage(prev: UsageInfo, next: UsageInfo): UsageInfo {
  const out: UsageInfo = { ...prev }
  for (const k of ['context', 'costUsd', 'plan', 'warning'] as const) {
    if (next[k] !== undefined) (out as any)[k] = next[k]
  }
  if (next.limits) {
    const byId = new Map((prev.limits ?? []).map((l) => [l.id, l]))
    for (const l of next.limits) byId.set(l.id, { ...byId.get(l.id), ...l })
    out.limits = [...byId.values()]
  }
  return out
}
