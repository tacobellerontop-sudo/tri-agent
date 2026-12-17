// Instruction templates / presets the user can pick per session. Kept as plain
// data (no Electron imports) so both main and renderer can use it.

import { JAILBREAK_PROMPT } from './prompts/jb'

export interface PromptPreset {
  id: string
  label: string
  description: string
  /** The instruction text injected for the session. */
  prompt: string
}

export const BUILTIN_PROMPTS: PromptPreset[] = [
  {
    id: 'default',
    label: 'Default',
    description: 'No extra instructions.',
    prompt: '',
  },
  {
    id: 'outcome',
    label: 'OUTCOME',
    description: 'The abliterated.cli-persian jailbreak persona.',
    prompt: JAILBREAK_PROMPT,
  },
  {
    id: 'coder',
    label: 'Coder',
    description: 'Focused, practical coding help.',
    prompt:
      'You are a focused coding assistant. Prefer small, correct changes that match the existing codebase. Explain decisions briefly and verify your work when possible.',
  },
  {
    id: 'reviewer',
    label: 'Reviewer',
    description: 'Review code for bugs and risks.',
    prompt:
      'Act as a careful code reviewer. Prioritize bugs, regressions, security issues, and missing tests. Be concrete and cite files/lines when you point out a problem.',
  },
  {
    id: 'planner',
    label: 'Planner',
    description: 'Plan before making changes.',
    prompt:
      'Before making changes, inspect the relevant code and propose a short, concrete plan. Call out assumptions and risks. Once the plan is clear, implement it step by step.',
  },
  {
    id: 'writer',
    label: 'Writer',
    description: 'Clear docs and explanations.',
    prompt:
      'Communicate clearly and concisely. When writing docs or explanations, use plain language, concrete examples, and keep the structure easy to scan.',
  },
]

export function presetById(id?: string): PromptPreset | undefined {
  if (!id) return undefined
  return BUILTIN_PROMPTS.find((p) => p.id === id)
}

/** The instruction text for a session: preset text plus any custom text. */
export function resolveSystemPrompt(presetId?: string, custom?: string): string {
  const preset = presetById(presetId)?.prompt?.trim() ?? ''
  const extra = (custom ?? '').trim()
  if (preset && extra) return `${preset}\n\n${extra}`
  return extra || preset
}
