import { applyEvent, type ChatEvent, type ChatItem } from '../../shared/chat'
import type { AdapterFactory, AdapterOptions, AgentAdapter } from '../../electron/agents/adapter'

export function harness(make: AdapterFactory, opts: Partial<AdapterOptions> = {}) {
  const writes: any[] = []
  const events: ChatEvent[] = []
  let items: ChatItem[] = []
  const adapter: AgentAdapter = make(
    { model: 'default', cwd: '/w', ...opts },
    {
      write: (m) => writes.push(m),
      emit: (e) => { events.push(e); items = applyEvent(items, e) },
    },
  )
  return {
    adapter,
    writes,
    events,
    get items() { return items },
    feed: (...msgs: any[]) => msgs.forEach((m) => adapter.handle(m)),
  }
}

/** Let queued promise callbacks run. */
export const tick = () => new Promise((r) => setTimeout(r, 0))
