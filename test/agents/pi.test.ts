import { describe, expect, it } from 'vitest'
import { PiAdapter } from '../../electron/agents/pi'
import { harness } from './harness'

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
    expect(h.writes.at(-1)).toMatchObject({ type: 'get_state' })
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
    expect(h.writes.at(-1)).toEqual({ type: 'extension_ui_response', id: 'u3', cancelled: true })
    expect(h.items.filter((i) => i.kind === 'permission').map((i) => i.kind === 'permission' && i.resolved)).toEqual(['Yes', 'B'])
  })
})
