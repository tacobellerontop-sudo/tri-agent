import { describe, expect, it } from 'vitest'
import { ClaudeAdapter } from '../../electron/agents/claude'
import { harness } from './harness'
import { encodeAnswers } from '../../shared/chat'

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
    expect(h.writes[1]).toEqual({ type: 'user', message: { role: 'user', content: 'hello' }, parent_tool_use_id: null, uuid: expect.any(String) })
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

describe('ClaudeAdapter models and usage', () => {
  const init = (h: ReturnType<typeof harness>) => {
    h.adapter.start()
    const id = h.writes[0].request_id
    h.feed({
      type: 'control_response',
      response: { subtype: 'success', request_id: id, response: { models: [
        { value: 'default', displayName: 'Default (recommended)', description: 'Fable 5.2', supportedEffortLevels: ['low', 'high'] },
        { value: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5' },
      ] } },
    })
  }

  it('lists the models Claude reports and asks for usage', () => {
    const h = harness(make, { effort: 'high' })
    expect(h.adapter.args().join(' ')).toContain('--effort high')
    init(h)
    expect(h.events).toContainEqual({
      type: 'models',
      current: 'default',
      effort: 'high',
      models: [
        { id: 'default', label: 'Default (recommended)', group: 'Latest', description: 'Fable 5.2', efforts: ['low', 'high'] },
        { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', group: 'Specific versions', description: undefined, efforts: undefined },
      ],
    })
    expect(h.writes.slice(1).map((w) => w.request.subtype)).toEqual(['get_usage', 'get_context_usage'])
  })

  it('switches model and effort live and confirms on success', () => {
    const h = harness(make)
    h.adapter.setModel('opus')
    h.adapter.setEffort('max')
    expect(h.writes[0].request).toEqual({ subtype: 'set_model', model: 'opus' })
    expect(h.writes[1].request).toEqual({ subtype: 'apply_flag_settings', settings: { effortLevel: 'max' } })
    h.feed({ type: 'control_response', response: { subtype: 'success', request_id: h.writes[0].request_id } })
    h.feed({ type: 'control_response', response: { subtype: 'error', request_id: h.writes[1].request_id, error: 'nope' } })
    expect(h.events[0]).toEqual({ type: 'model', model: 'opus' })
    expect(h.items.at(-1)).toMatchObject({ kind: 'notice', text: "Couldn't set effort to max: nope" })
  })

  it('reports plan limits, context and cost', () => {
    const h = harness(make)
    init(h)
    const [usageReq, ctxReq] = h.writes.slice(1)
    h.feed(
      { type: 'control_response', response: { subtype: 'success', request_id: usageReq.request_id, response: {
        session: { total_cost_usd: 0.42 },
        subscription_type: 'max',
        rate_limits: {
          five_hour: { utilization: 37, resets_at: '2026-12-02T09:00:00Z' },
          seven_day: { utilization: 12, resets_at: '2026-12-07T00:00:00Z' },
          seven_day_opus: null,
          model_scoped: [{ display_name: 'Fable', utilization: 50, resets_at: null }],
        },
      } } },
      { type: 'control_response', response: { subtype: 'success', request_id: ctxReq.request_id, response: { totalTokens: 31570, maxTokens: 500000 } } },
    )
    const usage = h.events.filter((e) => e.type === 'usage')
    expect(usage[0]).toEqual({ type: 'usage', usage: {
      plan: 'max',
      costUsd: 0.42,
      limits: [
        { id: 'five_hour', label: '5-hour limit', percent: 37, resetsAt: '2026-12-02T09:00:00Z' },
        { id: 'seven_day', label: 'Weekly limit', percent: 12, resetsAt: '2026-12-07T00:00:00Z' },
        { id: 'model:Fable', label: 'Weekly · Fable', percent: 50, resetsAt: null },
      ],
    } })
    expect(usage[1]).toEqual({ type: 'usage', usage: { context: { used: 31570, max: 500000 } } })
  })

  it('turns rate limit events into a limit update and a warning', () => {
    const h = harness(make)
    h.feed({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: 1798761600 } })
    const ev = h.events[0] as any
    expect(ev.usage.limits[0]).toMatchObject({ id: 'five_hour', percent: 100 })
    expect(ev.usage.warning).toMatch(/^Usage limit reached until /)
  })

  it('refreshes usage after each turn', () => {
    const h = harness(make)
    h.feed({ type: 'result', subtype: 'success' })
    expect(h.writes.map((w) => w.request.subtype)).toEqual(['get_usage', 'get_context_usage'])
  })
})

describe('ClaudeAdapter permission modes', () => {
  it('starts in the saved mode and lists the modes after initialize', () => {
    const h = harness(make, { mode: 'acceptEdits' })
    const args = h.adapter.args().join(' ')
    expect(args).toContain('--permission-mode acceptEdits')
    expect(args).toContain('--allow-dangerously-skip-permissions')
    h.adapter.start()
    h.feed({ type: 'control_response', response: { subtype: 'success', request_id: h.writes[0].request_id, response: { current_permission_mode: 'acceptEdits', models: [] } } })
    const modes = h.events.find((e) => e.type === 'modes') as any
    expect(modes.current).toBe('acceptEdits')
    expect(modes.modes.map((m: any) => m.id)).toEqual(['default', 'acceptEdits', 'auto', 'plan', 'dontAsk', 'bypassPermissions'])
    expect(modes.modes.find((m: any) => m.id === 'bypassPermissions').danger).toBe(true)
  })

  it('switches mode live and follows mode changes Claude reports', () => {
    const h = harness(make)
    h.adapter.setMode('plan')
    expect(h.writes[0].request).toEqual({ subtype: 'set_permission_mode', mode: 'plan' })
    h.feed({ type: 'control_response', response: { subtype: 'success', request_id: h.writes[0].request_id } })
    expect(h.events.at(-1)).toEqual({ type: 'mode', mode: 'plan' })
    h.feed({ type: 'system', subtype: 'status', permissionMode: 'default' })
    expect(h.events.at(-1)).toEqual({ type: 'mode', mode: 'default' })
  })

  it('shows a plan approval card that leaves plan mode', () => {
    const h = harness(make)
    h.feed({ type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '1. Do it' } } })
    expect(h.items[0]).toMatchObject({ kind: 'permission', title: 'Ready to start on this plan?', detail: '1. Do it', markdown: true })
    h.adapter.answer('p1', 'plan:acceptEdits')
    expect(h.writes.at(-1).response.response).toEqual({
      behavior: 'allow', updatedInput: { plan: '1. Do it' },
      updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
    })
    expect(h.events).toContainEqual({ type: 'mode', mode: 'acceptEdits' })
  })
})

describe('ClaudeAdapter AskUserQuestion', () => {
  const questions = [
    { question: 'Which account should own the repo?', header: 'GH account', multiSelect: false, options: [
      { label: 'Mine', description: 'Sign in with your own account' },
      { label: 'The token one', description: 'Use GH_TOKEN' },
    ] },
    { question: 'What should it include?', header: 'Contents', multiSelect: true, options: [{ label: 'README' }, { label: 'License' }] },
  ]

  it('shows a question card and returns the answers as the tool input', () => {
    const h = harness(make)
    h.feed({ type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions } } })
    expect(h.items[0]).toMatchObject({ kind: 'permission', title: 'Claude has some questions', questions: [
      { question: 'Which account should own the repo?', header: 'GH account', options: [{ label: 'Mine', description: 'Sign in with your own account' }, { label: 'The token one', description: 'Use GH_TOKEN' }] },
      { question: 'What should it include?', header: 'Contents', multiSelect: true, options: [{ label: 'README' }, { label: 'License' }] },
    ] })
    const answers = { 'Which account should own the repo?': 'Mine', 'What should it include?': 'README, License' }
    h.adapter.answer('q1', encodeAnswers(answers))
    expect(h.writes.at(-1).response.response).toEqual({ behavior: 'allow', updatedInput: { questions, answers } })
    expect(h.items[0]).toMatchObject({ resolved: 'Mine · README, License' })
  })

  it('skipping a question denies the tool', () => {
    const h = harness(make)
    h.feed({ type: 'control_request', request_id: 'q2', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions } } })
    h.adapter.answer('q2', 'deny')
    expect(h.writes.at(-1).response.response.behavior).toBe('deny')
  })

  it('falls back to a plain permission card for malformed input', () => {
    const h = harness(make)
    h.feed({ type: 'control_request', request_id: 'q3', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: 'nope' } } })
    expect(h.items[0]).toMatchObject({ title: 'Allow AskUserQuestion?' })
    expect(h.items[0]).not.toHaveProperty('questions')
  })

  describe('steering', () => {
    const busyEvents = (h: any) => h.events.filter((e: any) => e.type === 'busy').map((e: any) => e.busy)

    it('sends a message typed mid-turn with priority next and stays busy until it is answered', () => {
      const h = harness(make)
      h.adapter.prompt('fix the bug')
      h.feed({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } }, parent_tool_use_id: null })
      h.adapter.prompt('use the other file')
      const [first, second] = h.writes.filter((w) => w.type === 'user')
      expect(first.priority).toBeUndefined()
      expect(second).toMatchObject({ message: { content: 'use the other file' }, priority: 'next' })
      // The turn folded both in.
      h.feed({ type: 'result', subtype: 'success', user_message_uuids: [first.uuid, second.uuid] })
      expect(busyEvents(h)).toEqual([true, false])
    })

    it('stays busy when the turn ends before reading the steering message, then runs it', () => {
      const h = harness(make)
      h.adapter.prompt('a')
      h.adapter.prompt('b')
      const [a, b] = h.writes.filter((w) => w.type === 'user')
      h.feed({ type: 'result', subtype: 'success', user_message_uuids: [a.uuid] })
      expect(busyEvents(h)).toEqual([true])
      h.feed({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm2' } }, parent_tool_use_id: null })
      h.feed({ type: 'result', subtype: 'success', user_message_uuid: b.uuid })
      expect(busyEvents(h)).toEqual([true, false])
    })

    it('treats a result without uuids (older CLI) as answering everything', () => {
      const h = harness(make)
      h.adapter.prompt('a')
      h.adapter.prompt('b')
      h.feed({ type: 'result', subtype: 'success' })
      expect(busyEvents(h)).toEqual([true, false])
      // ...and goes busy again if a turn starts for the late message.
      h.feed({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm2' } }, parent_tool_use_id: null })
      expect(busyEvents(h)).toEqual([true, false, true])
    })

    it('stop between turns stops waiting for queued messages', () => {
      const h = harness(make)
      h.adapter.prompt('a')
      h.adapter.prompt('b')
      const [a] = h.writes.filter((w) => w.type === 'user')
      h.feed({ type: 'result', subtype: 'success', user_message_uuids: [a.uuid] })
      h.adapter.interrupt()
      expect(busyEvents(h)).toEqual([true, false])
    })

    const ask = {
      type: 'control_request', request_id: 'q1',
      request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which DB?', options: [{ label: 'pg' }, { label: 'sqlite' }] }] } },
    }

    it('typing while a question is open answers it as replied in chat', () => {
      const h = harness(make)
      h.feed({ type: 'system', subtype: 'init', session_id: 's', capabilities: ['ask_user_question_unanswered_v1'] })
      h.adapter.prompt('start')
      h.feed(ask)
      h.adapter.prompt('neither, use duckdb')
      const resp = h.writes.find((w) => w.type === 'control_response')
      expect(resp.response).toMatchObject({
        request_id: 'q1',
        response: { behavior: 'allow', updatedInput: { answers: {}, annotations: { 'Which DB?': { unanswered: 'replied_in_chat' } } } },
      })
      expect(h.writes.indexOf(resp)).toBeLessThan(h.writes.findIndex((w) => w.message?.content === 'neither, use duckdb'))
      expect(h.events).toContainEqual({ type: 'permission-resolved', requestId: 'q1', choice: 'Replied in chat' })
    })

    it('denies the question on CLIs without replied-in-chat support', () => {
      const h = harness(make)
      h.adapter.prompt('start')
      h.feed(ask)
      h.adapter.prompt('neither')
      expect(h.writes.find((w) => w.type === 'control_response').response.response).toMatchObject({ behavior: 'deny' })
    })
  })
})
