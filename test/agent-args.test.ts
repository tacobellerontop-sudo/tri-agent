import { describe, expect, it } from 'vitest'
import { cmdShimArgs, isAgentId, quoteCmdArg, splitLines } from '../electron/agent-args'

describe('isAgentId', () => {
  it('accepts known agents', () => {
    expect(isAgentId('claude')).toBe(true)
    expect(isAgentId('opencode')).toBe(true)
    expect(isAgentId('pi')).toBe(true)
  })

  it('rejects unknown and prototype keys', () => {
    expect(isAgentId('bash')).toBe(false)
    expect(isAgentId('toString')).toBe(false)
    expect(isAgentId('__proto__')).toBe(false)
  })
})

describe('cmdShimArgs', () => {
  it('wraps the whole command line so cmd strips only the outer quotes', () => {
    expect(cmdShimArgs('C:\\npm\\pi.cmd', ['--mode', 'rpc'])).toEqual(['/d', '/s', '/c', '"C:\\npm\\pi.cmd --mode rpc"'])
  })

  it('quotes paths and values with spaces', () => {
    expect(cmdShimArgs('C:\\Program Files\\nodejs\\opencode.cmd', ['--session', 'C:\\Users\\A B\\s.jsonl'])).toEqual([
      '/d', '/s', '/c', '""C:\\Program Files\\nodejs\\opencode.cmd" --session "C:\\Users\\A B\\s.jsonl""',
    ])
  })

  it('refuses double quotes in arguments', () => {
    expect(() => quoteCmdArg('a"b')).toThrow()
  })

  it('quotes cmd metacharacters', () => {
    expect(quoteCmdArg('a&b')).toBe('"a&b"')
    expect(quoteCmdArg('anthropic/claude-sonnet-4-5')).toBe('anthropic/claude-sonnet-4-5')
  })
})

describe('splitLines', () => {
  it('keeps a partial last line for the next chunk', () => {
    expect(splitLines('{"a":1}\n{"b"')).toEqual({ lines: ['{"a":1}'], rest: '{"b"' })
  })

  it('strips CR and splits only on LF', () => {
    expect(splitLines('x\r\ny\u2028z\n')).toEqual({ lines: ['x', 'y\u2028z'], rest: '' })
  })
})
