// Types and the transcript reducer shared by the Electron main process (which
// persists conversations) and the renderer (which draws them). Every agent
// adapter translates its CLI's own protocol into these ChatEvents, so the UI
// never needs to know which agent it is talking to.

export type AgentId = 'claude' | 'opencode' | 'pi'

export type ToolStatus = 'running' | 'done' | 'error'

export interface PermissionOption {
  id: string
  label: string
  /** Drives the button style. */
  kind: 'allow' | 'allow-always' | 'deny' | 'neutral'
}

export interface PlanEntry {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export type ChatItem =
  | { kind: 'user'; id: string; text: string }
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
      options: PermissionOption[]
      /** Label of the option picked, or "cancelled"; unset while waiting. */
      resolved?: string
    }
  | { kind: 'plan'; id: string; entries: PlanEntry[] }
  | { kind: 'notice'; id: string; level: 'error' | 'info'; text: string; auth?: boolean }

export type ChatEvent =
  | { type: 'user'; text: string }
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
  | { type: 'permission'; requestId: string; title: string; detail?: string; options: PermissionOption[] }
  | { type: 'permission-resolved'; requestId: string; choice: string }
  | { type: 'plan'; entries: PlanEntry[] }
  | { type: 'notice'; level: 'error' | 'info'; text: string; auth?: boolean }
  // State changes that don't add transcript items:
  | { type: 'busy'; busy: boolean }
  | { type: 'session'; sessionId: string }
  | { type: 'exit'; code: number | null }

export interface ConversationMeta {
  id: string
  agent: AgentId
  model: string
  folder: string
  title: string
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
      return [...items, { kind: 'user', id: nextId(items, 'user'), text: ev.text }]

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
          options: ev.options,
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
