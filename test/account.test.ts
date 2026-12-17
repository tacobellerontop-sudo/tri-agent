import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { claudeAccount, localAccount } from '../electron/account'

const home = (rel: string[], data: unknown) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tri-acct-'))
  fs.mkdirSync(path.join(dir, ...rel.slice(0, -1)), { recursive: true })
  fs.writeFileSync(path.join(dir, ...rel), JSON.stringify(data))
  return dir
}

describe('claudeAccount', () => {
  it('prefers the email', () => {
    expect(claudeAccount({ email: 'lx@example.com', subscriptionType: 'max' })).toEqual({ label: 'lx@example.com', detail: 'Signed in as lx@example.com · max' })
  })
  it('names API keys and cloud providers', () => {
    expect(claudeAccount({ apiKeySource: 'ANTHROPIC_API_KEY' }).label).toBe('API key')
    expect(claudeAccount({ apiProvider: 'bedrock' }).label).toBe('Bedrock')
  })
  it('is null when not signed in', () => {
    expect(claudeAccount({})).toEqual({ label: null })
    expect(claudeAccount(undefined)).toEqual({ label: null })
  })
})

describe('localAccount', () => {
  it('lists opencode providers', () => {
    const dir = home(['.local', 'share', 'opencode', 'auth.json'], { anthropic: { type: 'oauth' }, openai: { type: 'api', key: 'x' } })
    expect(localAccount('opencode', dir)).toEqual({ label: 'Anthropic +1', detail: 'Signed in to Anthropic (subscription), OpenAI' })
  })
  it('reads pi credentials', () => {
    const dir = home(['.pi', 'agent', 'auth.json'], { 'github-copilot': { type: 'oauth' } })
    expect(localAccount('pi', dir).label).toBe('GitHub Copilot (subscription)')
  })
  it('is null with no or empty credentials', () => {
    expect(localAccount('pi', home(['.pi', 'agent', 'auth.json'], {})).label).toBeNull()
    expect(localAccount('opencode', fs.mkdtempSync(path.join(os.tmpdir(), 'tri-acct-'))).label).toBeNull()
  })
})

describe('localAccount with tri-agent keys', () => {
  it('counts providers tri-agent gives keys for, with or without an auth.json', async () => {
    const { localAccount } = await import('../electron/account')
    const fs = await import('fs'); const os = await import('os'); const path = await import('path')
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-'))
    expect(localAccount('pi', home, ['OpenRouter (key)'])).toEqual({ label: 'OpenRouter (key)', detail: 'Signed in to OpenRouter (key)' })
    expect(localAccount('pi', home, []).label).toBeNull()
    fs.rmSync(home, { recursive: true, force: true })
  })
})
