import { describe, expect, it } from 'vitest'
import { AcpAdapter } from '../../electron/agents/acp'
import { harness, tick } from './harness'

const make = (o: any, io: any) => new AcpAdapter(o, io)

/** Answer the adapter's last JSON-RPC call. */
function reply(h: ReturnType<typeof harness>, result: unknown) {
  const call = h.writes.at(-1)
  h.feed({ jsonrpc: '2.0', id: call.id, result })
  return call
}

describe('AcpAdapter (opencode)', () => {
  it('initializes, creates a session, sets the model, then sends queued prompts', async () => {
    const h = harness(make, { model: 'anthropic/claude-sonnet-4-5' })
    h.adapter.start()
    h.adapter.prompt('hi') // typed before the session exists
    expect(reply(h, { protocolVersion: 1 }).method).toBe('initialize')
    await tick()
    expect(reply(h, { sessionId: 'ses_1' })).toMatchObject({ method: 'session/new', params: { cwd: '/w', mcpServers: [] } })
    await tick()
    expect(reply(h, {})).toMatchObject({ method: 'session/set_config_option', params: { configId: 'model', value: 'anthropic/claude-sonnet-4-5' } })
    await tick()
    expect(h.writes.at(-1)).toMatchObject({ method: 'session/prompt', params: { sessionId: 'ses_1', prompt: [{ type: 'text', text: 'hi' }] } })
    expect(h.events).toContainEqual({ type: 'session', sessionId: 'ses_1' })
  })

  it('loads an existing session and drops the replayed history', async () => {
    const h = harness(make, { resume: 'ses_old' })
    h.adapter.start()
    reply(h, {})
    await tick()
    expect(h.writes.at(-1)).toMatchObject({ method: 'session/load', params: { sessionId: 'ses_old' } })
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old' } } } })
    reply(h, {})
    await tick()
    expect(h.items).toEqual([])
    expect(h.events).toContainEqual({ type: 'session', sessionId: 'ses_old' })
  })

  it('maps updates, tool calls and permission requests', async () => {
    const h = harness(make)
    h.adapter.start()
    reply(h, {}); await tick()
    reply(h, { sessionId: 's' }); await tick()
    h.adapter.prompt('go')
    const prompt = h.writes.at(-1)
    const upd = (update: any) => h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update } })
    upd({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'plan' } })
    upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Edit' } })
    upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ing.' } })
    upd({ sessionUpdate: 'tool_call', toolCallId: 'tc', title: 'bash', kind: 'execute', status: 'pending', rawInput: {} })
    h.feed({
      jsonrpc: '2.0', id: 7, method: 'session/request_permission',
      params: { sessionId: 's', toolCall: { toolCallId: 'tc', title: 'bash', rawInput: { command: 'npm test' } }, options: [
        { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
        { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
      ] },
    })
    h.adapter.answer('acp-7', 'once')
    expect(h.writes.at(-1)).toEqual({ jsonrpc: '2.0', id: 7, result: { outcome: { outcome: 'selected', optionId: 'once' } } })
    upd({ sessionUpdate: 'tool_call_update', toolCallId: 'tc', status: 'completed', rawInput: { command: 'npm test' }, content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
    h.feed({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } })
    await tick()

    expect(h.items.map((i) => i.kind)).toEqual(['thinking', 'assistant', 'tool', 'permission'])
    expect(h.items[1]).toMatchObject({ text: 'Editing.' })
    expect(h.items[2]).toMatchObject({ name: 'execute', status: 'done', output: 'ok', input: { command: 'npm test' } })
    expect(h.items[3]).toMatchObject({ detail: 'npm test', resolved: 'Allow once' })
    expect(h.events.at(-1)).toEqual({ type: 'busy', busy: false })
  })

  it('cancels with session/cancel and reports prompt errors', async () => {
    const h = harness(make)
    h.adapter.start()
    reply(h, {}); await tick()
    reply(h, { sessionId: 's' }); await tick()
    h.adapter.prompt('go')
    const prompt = h.writes.at(-1)
    h.adapter.interrupt()
    expect(h.writes.at(-1)).toEqual({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's' } })
    h.feed({ jsonrpc: '2.0', id: prompt.id, error: { code: -32000, message: 'Authentication required' } })
    await tick()
    expect(h.items.at(-1)).toMatchObject({ kind: 'notice', level: 'error', auth: true })
  })

  it('queues messages sent while a prompt runs and sends them together when it ends', async () => {
    const h = harness(make)
    h.adapter.start()
    reply(h, {}); await tick()
    reply(h, { sessionId: 's' }); await tick()
    h.adapter.prompt('go')
    const first = h.writes.at(-1)
    h.adapter.prompt('also this')
    h.adapter.prompt('and that')
    expect(h.writes.filter((w) => w.method === 'session/prompt')).toHaveLength(1)
    h.feed({ jsonrpc: '2.0', id: first.id, result: { stopReason: 'end_turn' } })
    await tick()
    const second = h.writes.at(-1)
    expect(second).toMatchObject({ method: 'session/prompt', params: { prompt: [{ type: 'text', text: 'also this\n\nand that' }] } })
    expect(h.events.some((e) => e.type === 'busy' && !e.busy)).toBe(false)
    h.feed({ jsonrpc: '2.0', id: second.id, result: { stopReason: 'end_turn' } })
    await tick()
    expect(h.events.at(-1)).toEqual({ type: 'busy', busy: false })
  })

  it('says so when a turn ends with nothing to show', async () => {
    const h = harness(make)
    h.adapter.start()
    reply(h, {}); await tick()
    reply(h, { sessionId: 's' }); await tick()
    h.adapter.prompt('hi')
    h.feed({ jsonrpc: '2.0', id: h.writes.at(-1).id, result: { stopReason: 'end_turn' } })
    await tick()
    expect(h.items.at(-1)).toMatchObject({ kind: 'notice', level: 'info', text: expect.stringContaining('finished without a reply') })

    h.adapter.prompt('again')
    const p = h.writes.at(-1)
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } } } })
    h.feed({ jsonrpc: '2.0', id: p.id, result: { stopReason: 'end_turn' } })
    await tick()
    expect(h.events.filter((e) => e.type === 'notice')).toHaveLength(1)
  })

  it('refuses client methods it did not advertise', () => {
    const h = harness(make)
    h.feed({ jsonrpc: '2.0', id: 3, method: 'fs/read_text_file', params: {} })
    expect(h.writes[0]).toMatchObject({ id: 3, error: { code: -32601 } })
  })
})

describe('AcpAdapter models and usage', () => {
  it('reads models from session config options and switches live', async () => {
    const h = harness(make)
    h.adapter.start()
    reply(h, {}); await tick()
    reply(h, { sessionId: 's', configOptions: [
      { id: 'model', category: 'model', type: 'select', currentValue: 'opencode/big-pickle', options: [
        { value: 'opencode/big-pickle', name: 'OpenCode Zen/Big Pickle' },
        { value: 'anthropic/claude-sonnet-5', name: 'Anthropic/Claude Sonnet 5' },
      ] },
      { id: 'mode', category: 'mode', type: 'select', currentValue: 'build', options: [] },
    ] })
    await tick()
    const models = h.events.find((e) => e.type === 'models') as any
    expect(models.current).toBe('opencode/big-pickle')
    expect(models.models[1]).toEqual({ id: 'anthropic/claude-sonnet-5', label: 'Claude Sonnet 5', group: 'Anthropic', description: undefined, efforts: undefined })

    h.adapter.setModel('anthropic/claude-sonnet-5')
    expect(h.writes.at(-1)).toMatchObject({ method: 'session/set_config_option', params: { configId: 'model', value: 'anthropic/claude-sonnet-5' } })
    reply(h, {}); await tick()
    expect(h.events).toContainEqual({ type: 'model', model: 'anthropic/claude-sonnet-5' })
  })

  it('reports context and cost from usage_update', () => {
    const h = harness(make)
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'usage_update', used: 1200, size: 200000, cost: { amount: 0.01, currency: 'USD' } } } })
    expect(h.events[0]).toEqual({ type: 'usage', usage: { context: { used: 1200, max: 200000 }, costUsd: 0.01 } })
  })
})

describe('AcpAdapter retries', () => {
  it("says when opencode is retrying a failed model call, once per failure", () => {
    const h = harness(make)
    const retry = (attempt: number, message: string) => h.feed({
      jsonrpc: '2.0', method: 'session/update',
      params: { sessionId: 's', update: { sessionUpdate: 'session_info_update', _meta: { 'opencode/retry': { attempt, nextRetryAt: new Date(Date.now() + 10_000).toISOString(), error: { type: 'provider.rate-limit', message } } } } },
    })
    retry(1, 'Rate limit exceeded')
    retry(2, 'Rate limit exceeded')
    const notices = h.events.filter((e) => e.type === 'notice')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ level: 'info', text: expect.stringMatching(/^opencode is retrying: Rate limit exceeded \(next try in (9|10)s\)/) })
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'session_info_update', _meta: { 'opencode/retry': null } } } })
    retry(1, 'Rate limit exceeded')
    expect(h.events.filter((e) => e.type === 'notice')).toHaveLength(2)
  })

  it('ignores session_info_update without retry info', () => {
    const h = harness(make)
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'session_info_update', title: 'x' } } })
    expect(h.events).toEqual([])
  })
})

describe('AcpAdapter permission modes', () => {
  const boot = async (mode?: string) => {
    const h = harness(make, { mode })
    h.adapter.start()
    reply(h, {}); await tick()
    reply(h, { sessionId: 's', configOptions: [
      { id: 'model', category: 'model', currentValue: 'a/b', options: [{ value: 'a/b', name: 'A/B' }] },
      { id: 'mode', category: 'mode', currentValue: 'build', options: [{ value: 'build', name: 'build' }, { value: 'plan', name: 'plan' }] },
    ] }); await tick()
    return h
  }

  it('offers ask, auto-approve and plan', async () => {
    const h = await boot()
    const modes = h.events.find((e) => e.type === 'modes') as any
    expect(modes.current).toBe('ask')
    expect(modes.modes.map((m: any) => m.id)).toEqual(['ask', 'auto', 'plan'])
  })

  it('auto-approves permission requests without a card', async () => {
    const h = await boot('auto')
    h.feed({ jsonrpc: '2.0', id: 9, method: 'session/request_permission', params: { toolCall: { title: 'bash' }, options: [
      { optionId: 'rej', kind: 'reject_once', name: 'Reject' }, { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
    ] } })
    expect(h.writes.at(-1)).toEqual({ jsonrpc: '2.0', id: 9, result: { outcome: { outcome: 'selected', optionId: 'once' } } })
    expect(h.items.filter((i) => i.kind === 'permission')).toHaveLength(0)
  })

  it("switches opencode's agent to plan and back", async () => {
    const h = await boot()
    h.adapter.setMode('plan')
    expect(h.writes.at(-1)).toMatchObject({ method: 'session/set_config_option', params: { configId: 'mode', value: 'plan' } })
    reply(h, {}); await tick()
    expect(h.events.at(-1)).toEqual({ type: 'mode', mode: 'plan' })
    h.adapter.setMode('ask')
    expect(h.writes.at(-1)).toMatchObject({ params: { configId: 'mode', value: 'build' } })
    reply(h, {}); await tick()
    expect(h.events.at(-1)).toEqual({ type: 'mode', mode: 'ask' })
  })
})

describe('errorText', () => {
  it('adds the failure details opencode puts in error data', async () => {
    const { errorText } = await import('../../electron/agents/acp')
    expect(errorText({ code: -32603, message: 'Internal error: OpenCode service failure', data: { service: 'session', errorName: 'provider.api', status: 503, retryAfterMs: 2500 } }))
      .toBe('Internal error: OpenCode service failure (provider.api, HTTP 503, retry in 3s)')
    expect(errorText({ message: 'Internal error', data: { message: 'boom' } })).toBe('Internal error: boom')
    expect(errorText({ message: 'Internal error' })).toBe('Internal error')
  })
})

describe('AcpAdapter server events (opencode acp --port)', () => {
  /** Start a session and send a prompt, so a turn is running. */
  async function running(opts: any = {}) {
    const h = harness(make, { serverPort: 4100, ...opts })
    h.adapter.start()
    reply(h, { protocolVersion: 1 }); await tick()
    reply(h, { sessionId: 'ses_1' }); await tick()
    h.adapter.prompt('hi')
    return h
  }
  const status = (status: any, sessionID = 'ses_1') => ({ type: 'session.status', properties: { sessionID, status } })

  it('starts the server on the given port', () => {
    expect(harness(make, { serverPort: 4100 }).adapter.args()).toEqual(['acp', '--port', '4100'])
    expect(harness(make).adapter.args()).toEqual(['acp'])
  })

  it('says when opencode is retrying, once per failure and again as attempts pile up', async () => {
    const h = await running()
    const next = Date.now() + 4000
    for (const attempt of [1, 2, 3, 4, 5]) h.adapter.serverEvent!(status({ type: 'retry', attempt, message: 'upstream exploded', next }))
    const notices = h.events.filter((e) => e.type === 'notice') as any[]
    expect(notices).toHaveLength(2)
    expect(notices[0].text).toMatch(/^opencode is retrying: upstream exploded \(next try in [34]s\)\. Press stop/)
    expect(notices[1].text).toMatch(/^opencode is retrying \(attempt 5\): upstream exploded/)
  })

  it("ignores other sessions' events and events between turns", async () => {
    const h = await running()
    h.adapter.serverEvent!(status({ type: 'retry', attempt: 1, message: 'x', next: Date.now() }, 'ses_other'))
    h.adapter.serverEvent!({ type: 'server.heartbeat', properties: {} })
    expect(h.events.filter((e) => e.type === 'notice')).toEqual([])
    const idle = harness(make)
    idle.adapter.serverEvent!(status({ type: 'retry', attempt: 1, message: 'x', next: Date.now() }))
    expect(idle.events).toEqual([])
  })
})
