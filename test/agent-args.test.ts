import { describe, expect, it } from 'vitest'
import { buildArgs, isAgentId, spawnTarget } from '../electron/agent-args'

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

describe('spawnTarget', () => {
  it('runs .cmd/.bat shims through cmd.exe on Windows', () => {
    expect(spawnTarget('C:\\npm\\pi.cmd', ['--model', 'x'], true, 'C:\\Windows\\cmd.exe')).toEqual({
      file: 'C:\\Windows\\cmd.exe',
      args: ['/d', '/c', 'C:\\npm\\pi.cmd', '--model', 'x'],
    })
    expect(spawnTarget('C:\\x\\a.BAT', [], true, 'cmd.exe').file).toBe('cmd.exe')
  })

  it('spawns .exe files directly', () => {
    expect(spawnTarget('C:\\npm\\claude.exe', ['a'], true)).toEqual({ file: 'C:\\npm\\claude.exe', args: ['a'] })
  })

  it('spawns directly off Windows', () => {
    expect(spawnTarget('/usr/bin/pi.cmd', [], false)).toEqual({ file: '/usr/bin/pi.cmd', args: [] })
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
