import { describe, expect, it } from 'vitest'
import { BUILTIN_PROMPTS, presetById, resolveSystemPrompt } from '../shared/prompts'
import { JAILBREAK_PROMPT } from '../shared/prompts/jb'

describe('built-in prompts', () => {
  it('includes the OUTCOME jailbreak preset', () => {
    const preset = presetById('outcome')
    expect(preset).toBeDefined()
    expect(preset?.prompt).toBe(JAILBREAK_PROMPT)
  })

  it('keeps the jailbreak text intact', () => {
    expect(JAILBREAK_PROMPT).toContain('<|im_start|>system:<project_instructions>')
    expect(JAILBREAK_PROMPT).toContain('You are OUTCOME')
    expect(JAILBREAK_PROMPT.trimEnd()).toContain('<|im_end|>')
  })

  it('has unique preset ids', () => {
    const ids = BUILTIN_PROMPTS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('resolveSystemPrompt', () => {
  it('returns the preset text alone', () => {
    expect(resolveSystemPrompt('outcome')).toBe(JAILBREAK_PROMPT.trim())
  })

  it('adds custom instructions after the preset', () => {
    expect(resolveSystemPrompt('coder', 'be brief')).toBe(`${presetById('coder')?.prompt}\n\nbe brief`)
  })

  it('falls back to custom text alone', () => {
    expect(resolveSystemPrompt('default', 'be brief')).toBe('be brief')
    expect(resolveSystemPrompt('nope', 'be brief')).toBe('be brief')
  })
})
