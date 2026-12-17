import { describe, expect, it } from 'vitest'
import { PiAdapter } from '../../electron/agents/pi'
import { harness } from './harness'
import { encodeAnswers } from '../../shared/chat'

const make = (o: any, io: any) => new PiAdapter(o, io)

describe('PiAdapter', () => {
  it('starts RPC mode and resumes by session', () => {
    expect(harness(make, { resume: 'C:\\s\\x.jsonl', model: 'sonnet' }).adapter.args()).toEqual([
      '--mode', 'rpc', '--model', 'sonnet', '--session', 'C:\\s\\x.jsonl',
    ])
  })

  it('maps a full turn with a tool call', () => {
    const h = harness(make)
    h.adapter.prompt('list files')
    expect(h.writes[0]).toMatchObject({ type: 'prompt', message: 'list files' })
    h.feed(
      { id: 'tri-1', type: 'response', command: 'prompt', success: true },
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'hmm' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_start' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Sure.' } },
      { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'bash', args: { command: 'ls' } },
      { type: 'tool_execution_update', toolCallId: 'c1', toolName: 'bash', partialResult: { content: [{ type: 'text', text: 'a' }] } },
      { type: 'tool_execution_end', toolCallId: 'c1', toolName: 'bash', result: { content: [{ type: 'text', text: 'a\nb' }] }, isError: false },
      { type: 'agent_end', messages: [] },
      { type: 'response', command: 'get_state', success: true, data: { sessionFile: '/s/1.jsonl', sessionId: '1' } },
    )
    expect(h.items.map((i) => i.kind)).toEqual(['thinking', 'assistant', 'tool'])
    expect(h.items[2]).toMatchObject({ status: 'done', output: 'a\nb', input: { command: 'ls' } })
    expect(h.writes.slice(-2).map((w) => w.type)).toEqual(['get_state', 'get_session_stats'])
    expect(h.events).toContainEqual({ type: 'session', sessionId: '/s/1.jsonl' })
    expect(h.events).toContainEqual({ type: 'busy', busy: false })
  })

  it('reports model errors with a sign-in hint when it looks like auth', () => {
    const h = harness(make)
    h.feed({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'No API key found for anthropic' } })
    expect(h.items[0]).toMatchObject({ kind: 'notice', level: 'error', auth: true })
  })

  it('turns extension dialogs into cards and answers them', () => {
    const h = harness(make)
    h.feed({ type: 'extension_ui_request', id: 'u1', method: 'confirm', title: 'Run it?', message: 'rm -rf' })
    h.adapter.answer('u1', 'yes')
    expect(h.writes.at(-1)).toEqual({ type: 'extension_ui_response', id: 'u1', confirmed: true })
    h.feed({ type: 'extension_ui_request', id: 'u2', method: 'select', title: 'Pick', options: ['A', 'B'] })
    h.adapter.answer('u2', 'B')
    expect(h.writes.at(-1)).toEqual({ type: 'extension_ui_response', id: 'u2', value: 'B' })
    h.feed({ type: 'extension_ui_request', id: 'u3', method: 'input', title: 'Name?' })
    expect(h.items.at(-1)).toMatchObject({ kind: 'permission', questions: [{ question: 'Name?', options: [] }] })
    h.adapter.answer('u3', encodeAnswers({ 'Name?': 'Ada' }))
    expect(h.writes.at(-1)).toEqual({ type: 'extension_ui_response', id: 'u3', value: 'Ada' })
    expect(h.items.filter((i) => i.kind === 'permission').map((i) => i.kind === 'permission' && i.resolved)).toEqual(['Yes', 'B', 'Ada'])
  })
})

describe('PiAdapter models and usage', () => {
  it('lists models as provider/id and switches with set_model', () => {
    const h = harness(make, { effort: 'low' })
    expect(h.adapter.args()).toContain('--thinking')
    h.adapter.start()
    expect(h.writes.map((w) => w.type)).toEqual(['get_state', 'get_available_models'])
    h.feed(
      { type: 'response', command: 'get_state', success: true, data: { sessionFile: '/s.jsonl', model: { provider: 'anthropic', id: 'claude-sonnet-5' }, thinkingLevel: 'low' } },
      { type: 'response', command: 'get_available_models', success: true, data: { models: [
        { provider: 'anthropic', id: 'claude-sonnet-5', name: 'Claude Sonnet 5', reasoning: true, contextWindow: 200000 },
        { provider: 'openai', id: 'gpt-5', name: 'GPT-5', reasoning: false },
      ] } },
    )
    expect(h.events).toContainEqual({ type: 'model', model: 'anthropic/claude-sonnet-5', effort: 'low' })
    const models = h.events.find((e) => e.type === 'models') as any
    expect(models.current).toBe('anthropic/claude-sonnet-5')
    expect(models.models[0]).toEqual({ id: 'anthropic/claude-sonnet-5', label: 'Claude Sonnet 5', group: 'anthropic', contextWindow: 200000, efforts: ['off', 'minimal', 'low', 'medium', 'high'] })
    expect(models.models[1].efforts).toBeUndefined()

    h.adapter.setModel('openai/gpt-5')
    expect(h.writes.at(-1)).toMatchObject({ type: 'set_model', provider: 'openai', modelId: 'gpt-5' })
    h.feed({ type: 'response', command: 'set_model', success: true, data: { provider: 'openai', id: 'gpt-5' } })
    expect(h.events.at(-1)).toEqual({ type: 'model', model: 'openai/gpt-5' })
    h.adapter.setEffort('high')
    expect(h.writes.at(-1)).toMatchObject({ type: 'set_thinking_level', level: 'high' })
  })

  it('asks for session stats after each run', () => {
    const h = harness(make)
    h.feed({ type: 'agent_end', messages: [] })
    expect(h.writes.map((w) => w.type)).toEqual(['get_state', 'get_session_stats'])
    h.feed({ type: 'response', command: 'get_session_stats', success: true, data: { cost: 0.45, contextUsage: { tokens: 60000, contextWindow: 200000, percent: 30 } } })
    expect(h.events.at(-1)).toEqual({ type: 'usage', usage: { context: { used: 60000, max: 200000 }, costUsd: 0.45 } })
  })
})

describe('PiAdapter permission modes', () => {
  it('reports its single full-access mode', () => {
    const h = harness(make)
    h.adapter.start()
    expect(h.events).toContainEqual(expect.objectContaining({ type: 'modes', current: 'full' }))
  })

  it('steers a running prompt, and falls back to a follow-up on a pi without steering', () => {
    const h = harness(make)
    h.adapter.prompt('build it')
    h.feed({ id: 'tri-1', type: 'response', command: 'prompt', success: true }, { type: 'agent_start' })
    h.adapter.prompt('skip the tests')
    expect(h.writes.at(-1)).toEqual({ id: 'tri-2', type: 'prompt', message: 'skip the tests', streamingBehavior: 'steer' })
    h.feed({ id: 'tri-2', type: 'response', command: 'prompt', success: true })

    h.adapter.prompt('and lint')
    h.feed({ id: 'tri-3', type: 'response', command: 'prompt', success: false, error: 'Agent is already processing' })
    expect(h.items.some((i) => i.kind === 'notice')).toBe(false)
    h.feed({ type: 'agent_end', messages: [] })
    expect(h.writes.find((w) => w.type === 'prompt' && w.message === 'and lint' && !w.streamingBehavior)).toBeTruthy()
    expect(h.events.filter((e) => e.type === 'busy').map((e: any) => e.busy)).toEqual([true, false, true])
  })
})


describe('PiAdapter runs (pi 1.x events)', () => {
  const assistantEnd = (extra: any = {}) => ({ type: 'message_end', message: { role: 'assistant', content: [], ...extra } })

  it('passes session instructions as a file', () => {
    expect(harness(make, { systemPromptFile: 'C:\\tmp\\p.md' }).adapter.args()).toEqual([
      '--mode', 'rpc', '--append-system-prompt', 'C:\\tmp\\p.md',
    ])
  })

  it('stays busy through automatic retries and says it is retrying', () => {
    const h = harness(make)
    h.adapter.prompt('hi')
    h.feed(
      { type: 'agent_start' },
      assistantEnd({ stopReason: 'error', errorMessage: '500 upstream exploded' }),
      { type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: '500 upstream exploded' },
      { type: 'agent_end', messages: [], willRetry: true },
    )
    expect(h.events.filter((e) => e.type === 'busy')).toEqual([{ type: 'busy', busy: true }])
    expect(h.items.at(-1)).toMatchObject({ kind: 'notice', level: 'info' })
    expect((h.items.at(-1) as any).text).toContain('attempt 1 of 3 in 2s')
    h.feed(
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'ok' } },
      { type: 'agent_end', messages: [], willRetry: false },
      { type: 'agent_settled', aborted: false },
    )
    expect(h.events.filter((e) => e.type === 'busy').at(-1)).toEqual({ type: 'busy', busy: false })
  })

  it('reports when the retries run out', () => {
    const h = harness(make)
    h.adapter.prompt('hi')
    h.feed({ type: 'auto_retry_end', success: false, attempt: 3, finalError: 'terminated' })
    expect(h.items.at(-1)).toMatchObject({ kind: 'notice', level: 'error', text: 'pi gave up: terminated' })
  })

  it('says so when the model sends back nothing', () => {
    const h = harness(make)
    h.adapter.prompt('hi')
    h.feed({ type: 'agent_start' }, assistantEnd({ stopReason: 'stop' }), { type: 'agent_end', messages: [] }, { type: 'agent_settled', aborted: false })
    expect((h.items.at(-1) as any).text).toContain('finished without a reply')
    expect(h.events.filter((e) => e.type === 'busy').at(-1)).toEqual({ type: 'busy', busy: false })
  })

  it('once pi sends agent_settled, only that ends a prompt', () => {
    const h = harness(make)
    h.adapter.prompt('one')
    h.feed({ type: 'agent_start' }, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'a' } }, { type: 'agent_end', messages: [] }, { type: 'agent_settled', aborted: false })
    h.adapter.prompt('two')
    h.feed({ type: 'agent_start' }, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'b' } }, { type: 'agent_end', messages: [] })
    expect(h.events.filter((e) => e.type === 'busy').at(-1)).toEqual({ type: 'busy', busy: true })
    h.feed({ type: 'agent_settled', aborted: false })
    expect(h.events.filter((e) => e.type === 'busy').at(-1)).toEqual({ type: 'busy', busy: false })
  })

  it('ends the prompt when an extension command handles it', () => {
    const h = harness(make)
    h.adapter.prompt('/hello')
    h.feed({ id: 'tri-1', type: 'response', command: 'prompt', success: true, data: { disposition: 'handled' } })
    expect(h.events.filter((e) => e.type === 'busy').at(-1)).toEqual({ type: 'busy', busy: false })
  })

  it('offers the thinking levels each model maps', async () => {
    const { piThinkingLevels } = await import('../../electron/agents/pi')
    expect(piThinkingLevels({ reasoning: false })).toBeUndefined()
    expect(piThinkingLevels({ reasoning: true })).toEqual(['off', 'minimal', 'low', 'medium', 'high'])
    expect(piThinkingLevels({ reasoning: true, thinkingLevelMap: { off: null, xhigh: 'xhigh', max: 'max' } }))
      .toEqual(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  })
})
