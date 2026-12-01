import { describe, expect, it } from 'vitest'
import { buildArgs, commandFor, isAgentId } from '../electron/agent-args'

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

describe('commandFor', () => {
  it('uses the .cmd shim on Windows', () => {
    expect(commandFor('claude', true)).toBe('claude.cmd')
    expect(commandFor('opencode', true)).toBe('opencode.cmd')
  })

  it('uses the bare binary elsewhere', () => {
    expect(commandFor('pi', false)).toBe('pi')
  })
})

describe('buildArgs', () => {
  it('omits --model for "default" or empty', () => {
    expect(buildArgs('default')).toEqual([])
    expect(buildArgs('')).toEqual([])
  })

  it('passes the model through', () => {
    expect(buildArgs('sonnet')).toEqual(['--model', 'sonnet'])
  })

  it('appends extra args after the model', () => {
    expect(buildArgs('opus', ['--verbose'])).toEqual(['--model', 'opus', '--verbose'])
    expect(buildArgs('default', ['--verbose'])).toEqual(['--verbose'])
  })
})
