import { describe, expect, it } from 'vitest'
import { ClaudeAdapter } from '../../electron/agents/claude'
import { harness } from './harness'

const make = (o: any, io: any) => new ClaudeAdapter(o, io)

describe('ClaudeAdapter', () => {
  it('uses stream-json both ways with stdio permission prompts', () => {
    const h = harness(make, { model: 'sonnet', resume: 'abc' })
    const args = h.adapter.args()
    expect(args).toEqual(expect.arrayContaining(['-p', '--verbose', '--include-partial-messages']))
    expect(args.join(' ')).toContain('--input-format stream-json')
    expect(args.join(' ')).toContain('--output-format stream-json')
    expect(args.join(' ')).toContain('--permission-prompt-tool stdio')
    expect(args.join(' ')).toContain('--model sonnet')
    expect(args.join(' ')).toContain('--resume abc')
    expect(harness(make).adapter.args()).not.toContain('--model')
  })

  it('sends initialize on start and user messages on prompt', () => {
    const h = harness(make)
    h.adapter.start()
    h.adapter.prompt('hello')
    expect(h.writes[0]).toMatchObject({ type: 'control_request', request: { subtype: 'initialize' } })
    expect(h.writes[1]).toEqual({ type: 'user', message: { role: 'user', content: 'hello' }, parent_tool_use_id: null })
    expect(h.events).toContainEqual({ type: 'busy', busy: true })
  })

  it('streams text, records tool calls and results, and ends the turn', () => {
    const h = harness(make)
    h.feed(
      { type: 'system', subtype: 'init', session_id: 'sess-1' },
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } }, parent_tool_use_id: null },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, parent_tool_use_id: null },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Let me ' } }, parent_tool_use_id: null },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'look.' } }, parent_tool_use_id: null },
      // The full message repeats the streamed text: only the tool call is new.
      { type: 'assistant', message: { id: 'm1', model: 'claude', content: [
        { type: 'text', text: 'Let me look.' },
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
      ] }, parent_tool_use_id: null },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a.txt\nb.txt' }] }, parent_tool_use_id: null },
      // Subagent traffic is ignored.
      { type: 'assistant', message: { id: 'm9', content: [{ type: 'text', text: 'inner' }] }, parent_tool_use_id: 't1' },
      { type: 'result', subtype: 'success', is_error: false, result: 'done' },
    )
    expect(h.events[0]).toEqual({ type: 'session', sessionId: 'sess-1' })
    expect(h.items).toEqual([
      { kind: 'assistant', id: 'assistant-0', text: 'Let me look.' },
      { kind: 'tool', id: 'tool-1', toolId: 't1', name: 'Bash', title: undefined, input: { command: 'ls' }, status: 'done', output: 'a.txt\nb.txt' },
    ])
    expect(h.events[h.events.length - 1]).toEqual({ type: 'busy', busy: false })
  })

  it('shows synthetic error messages as notices and flags sign-in problems', () => {
    const h = harness(make)
    h.feed({ type: 'assistant', message: { id: 'x', model: '<synthetic>', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] }, parent_tool_use_id: null })
    expect(h.items).toEqual([{ kind: 'notice', id: 'notice-0', level: 'error', text: 'Not logged in · Please run /login', auth: true }])
  })

  it('turns can_use_tool into a permission card and answers it', () => {
    const h = harness(make)
    h.feed({
      type: 'control_request',
      request_id: 'r1',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm -rf build' }, permission_suggestions: [{ type: 'addRules' }] },
    })
    const card = h.items[0]
    expect(card).toMatchObject({ kind: 'permission', requestId: 'r1', title: 'Allow Bash?', detail: 'rm -rf build' })
    expect(card.kind === 'permission' && card.options.map((o) => o.id)).toEqual(['allow', 'always', 'deny'])

    h.adapter.answer('r1', 'always')
    expect(h.writes.at(-1)).toEqual({
      type: 'control_response',
      response: { subtype: 'success', request_id: 'r1', response: { behavior: 'allow', updatedInput: { command: 'rm -rf build' }, updatedPermissions: [{ type: 'addRules' }] } },
    })
    expect(h.items[0]).toMatchObject({ resolved: 'Always allowed' })
    // A second answer for the same request is ignored.
    h.adapter.answer('r1', 'deny')
    expect(h.writes).toHaveLength(1)
  })

  it('denies open prompts and interrupts on stop', () => {
    const h = harness(make)
    h.feed({ type: 'control_request', request_id: 'r2', request: { subtype: 'can_use_tool', tool_name: 'Edit', input: {} } })
    h.adapter.interrupt()
    expect(h.writes[0].response.response.behavior).toBe('deny')
    expect(h.writes[1]).toMatchObject({ type: 'control_request', request: { subtype: 'interrupt' } })
  })

  it('answers control requests it cannot serve with an error', () => {
    const h = harness(make)
    h.feed({ type: 'control_request', request_id: 'r3', request: { subtype: 'hook_callback' } })
    expect(h.writes[0]).toMatchObject({ type: 'control_response', response: { subtype: 'error', request_id: 'r3' } })
  })
})
