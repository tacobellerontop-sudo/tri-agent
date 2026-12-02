import { describe, expect, it } from 'vitest'
import { applyEvent, looksLikeAuthError, settleTranscript, titleFrom, type ChatEvent, type ChatItem } from '../shared/chat'

const run = (...evs: ChatEvent[]) => evs.reduce<ChatItem[]>(applyEvent, [])

describe('applyEvent', () => {
  it('merges text deltas into one bubble and splits around tools', () => {
    const items = run(
      { type: 'user', text: 'hi' },
      { type: 'text', text: 'a' },
      { type: 'text', text: 'b' },
      { type: 'tool', toolId: 't', name: 'Read' },
      { type: 'text', text: 'c' },
    )
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    expect(items[1]).toMatchObject({ text: 'ab' })
  })

  it('separates consecutive text blocks', () => {
    expect(run({ type: 'text', text: 'one' }, { type: 'text', text: 'two', newBlock: true })[0]).toMatchObject({ text: 'one\n\ntwo' })
  })

  it('upserts tools by id, keeping fields not sent', () => {
    const items = run(
      { type: 'tool', toolId: 't', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool', toolId: 't', status: 'done', output: 'x' },
    )
    expect(items).toEqual([{ kind: 'tool', id: 'tool-0', toolId: 't', name: 'Bash', title: undefined, input: { command: 'ls' }, status: 'done', output: 'x' }])
  })

  it('resolves a permission once', () => {
    const opts = [{ id: 'a', label: 'Allow', kind: 'allow' as const }]
    const items = run(
      { type: 'permission', requestId: 'p', title: 'Allow?', options: opts },
      { type: 'permission-resolved', requestId: 'p', choice: 'Allowed' },
      { type: 'permission-resolved', requestId: 'p', choice: 'cancelled' },
    )
    expect(items[0]).toMatchObject({ resolved: 'Allowed' })
  })

  it('ignores state-only events', () => {
    const items = run({ type: 'busy', busy: true }, { type: 'session', sessionId: 'x' }, { type: 'exit', code: 0 })
    expect(items).toEqual([])
  })
})

describe('settleTranscript', () => {
  it('closes tools and prompts left open by a dead process', () => {
    const items = settleTranscript(run(
      { type: 'tool', toolId: 't', name: 'Bash' },
      { type: 'permission', requestId: 'p', title: 'Allow?', options: [] },
    ))
    expect(items[0]).toMatchObject({ status: 'error' })
    expect(items[1]).toMatchObject({ resolved: 'cancelled' })
  })
})

describe('titleFrom', () => {
  it('collapses whitespace and truncates', () => {
    expect(titleFrom('  fix   the\nbug ')).toBe('fix the bug')
    expect(titleFrom('x'.repeat(100), 10)).toBe('xxxxxxxxx…')
    expect(titleFrom('')).toBe('New chat')
  })
})

describe('looksLikeAuthError', () => {
  it.each([
    'Not logged in · Please run /login',
    'Invalid API key · Please run /login',
    'No API key found for anthropic',
    '401 Unauthorized',
    'OAuth token has expired',
  ])('flags %s', (t) => expect(looksLikeAuthError(t)).toBe(true))

  it.each(['Credit balance is too low', 'Overloaded'])('ignores %s', (t) => expect(looksLikeAuthError(t)).toBe(false))
})

import { mergeUsage } from '../shared/chat'

describe('mergeUsage', () => {
  it('keeps fields not sent and merges limits by id', () => {
    const a = mergeUsage({}, { plan: 'max', limits: [{ id: 'five_hour', label: '5h', percent: 10 }] })
    const b = mergeUsage(a, { context: { used: 1, max: 2 }, limits: [{ id: 'five_hour', label: '5h', percent: 40 }, { id: 'seven_day', label: '7d', percent: 5 }] })
    expect(b).toEqual({ plan: 'max', context: { used: 1, max: 2 }, limits: [
      { id: 'five_hour', label: '5h', percent: 40 },
      { id: 'seven_day', label: '7d', percent: 5 },
    ] })
    expect(mergeUsage({ warning: 'x' }, { warning: null }).warning).toBeNull()
  })
})
