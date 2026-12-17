import { describe, expect, it } from 'vitest'
import {
  apiKeyEnv, endpointId, endpointKeyVar, keyedProviders, keysView, normalizeBaseUrl, opencodeConfig, parseModelList, piModelsJson,
  type KeyStore,
} from '../shared/providers'

const store: KeyStore = {
  keys: [
    { provider: 'openrouter', key: 'sk-or-123456789' },
    { provider: 'anthropic', key: 'sk-ant-abcdefgh' },
    { provider: 'google', key: 'AIzaXXXXXXXX' },
  ],
  endpoints: [
    { id: 'lm-studio', name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', models: ['qwen3-coder'] },
    { id: 'gateway', name: 'Gateway', baseUrl: 'https://gw.example.com/v1', key: 'gw-secret-9876', models: ['a', 'b'] },
  ],
}

describe('apiKeyEnv', () => {
  it("uses each agent's own variable names", () => {
    const oc = apiKeyEnv('opencode', store)
    expect(oc).toMatchObject({ OPENROUTER_API_KEY: 'sk-or-123456789', ANTHROPIC_API_KEY: 'sk-ant-abcdefgh', GOOGLE_GENERATIVE_AI_API_KEY: 'AIzaXXXXXXXX' })
    const pi = apiKeyEnv('pi', store)
    expect(pi).toMatchObject({ OPENROUTER_API_KEY: 'sk-or-123456789', GEMINI_API_KEY: 'AIzaXXXXXXXX' })
    expect(pi.GOOGLE_GENERATIVE_AI_API_KEY).toBeUndefined()
  })

  it('passes endpoint keys by env var, never in the config', () => {
    const oc = apiKeyEnv('opencode', store)
    expect(oc[endpointKeyVar('gateway')]).toBe('gw-secret-9876')
    expect(oc.OPENCODE_CONFIG_CONTENT).not.toContain('gw-secret')
    expect(JSON.parse(oc.OPENCODE_CONFIG_CONTENT).provider.gateway.options.apiKey).toBe('{env:TRIAGENT_KEY_GATEWAY}')
    expect(apiKeyEnv('pi', store).OPENCODE_CONFIG_CONTENT).toBeUndefined()
  })

  it('gives claude the Anthropic key only when asked to', () => {
    expect(apiKeyEnv('claude', store)).toEqual({})
    const opted = { ...store, keys: [{ provider: 'anthropic', key: 'sk-ant-abcdefgh', useForClaude: true }] }
    expect(apiKeyEnv('claude', opted)).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-abcdefgh' })
  })
})

describe('opencodeConfig', () => {
  it('adds each endpoint as an openai-compatible provider', () => {
    expect(opencodeConfig({ keys: [], endpoints: [] })).toBeNull()
    expect(opencodeConfig(store)).toEqual({
      provider: {
        'lm-studio': { npm: '@ai-sdk/openai-compatible', name: 'LM Studio', options: { baseURL: 'http://localhost:1234/v1' }, models: { 'qwen3-coder': { name: 'qwen3-coder' } } },
        gateway: { npm: '@ai-sdk/openai-compatible', name: 'Gateway', options: { baseURL: 'https://gw.example.com/v1', apiKey: '{env:TRIAGENT_KEY_GATEWAY}' }, models: { a: { name: 'a' }, b: { name: 'b' } } },
      },
    })
  })
})

describe('piModelsJson', () => {
  it("keeps the user's own providers and replaces the ones tri-agent wrote before", () => {
    const existing = JSON.stringify({ providers: { mine: { baseUrl: 'x', api: 'openai-completions' }, old: { baseUrl: 'y' } }, extra: 1 })
    const doc = JSON.parse(piModelsJson(existing, store, ['old']))
    expect(Object.keys(doc.providers).sort()).toEqual(['gateway', 'lm-studio', 'mine'])
    expect(doc.extra).toBe(1)
    expect(doc.providers.gateway).toEqual({ name: 'Gateway', baseUrl: 'https://gw.example.com/v1', api: 'openai-completions', apiKey: '$TRIAGENT_KEY_GATEWAY', models: [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }] })
    expect(doc.providers['lm-studio'].apiKey).toBe('none')
  })

  it('starts a file when there is none', () => {
    expect(JSON.parse(piModelsJson(null, { keys: [], endpoints: [] }, []))).toEqual({ providers: {} })
  })
})

describe('helpers', () => {
  it('makes provider ids that never shadow built-in providers or each other', () => {
    expect(endpointId('LM Studio')).toBe('lm-studio')
    expect(endpointId('OpenAI')).toBe('openai-custom')
    expect(endpointId('lm studio', ['lm-studio'])).toBe('lm-studio-2')
    expect(endpointId('!!!')).toBe('custom')
  })

  it('checks base URLs', () => {
    expect(normalizeBaseUrl(' https://x.example.com/v1/ ')).toBe('https://x.example.com/v1')
    expect(() => normalizeBaseUrl('ftp://x')).toThrow(/http/)
    expect(() => normalizeBaseUrl('https://user:pw@x.example.com')).toThrow(/key box/)
    expect(() => normalizeBaseUrl('nope')).toThrow(/valid URL/)
  })

  it('parses model lists', () => {
    expect(parseModelList('a, b\nc  a')).toEqual(['a', 'b', 'c'])
  })

  it('shows only the last 4 characters of keys', () => {
    const v = keysView(store, true)
    expect(JSON.stringify(v)).not.toContain('sk-or-1234')
    expect(v.keys[0]).toEqual({ provider: 'openrouter', hint: '6789' })
    expect(v.endpoints[0]).toMatchObject({ id: 'lm-studio', hasKey: false })
  })

  it('names keyed providers for the sign-in button', () => {
    expect(keyedProviders('pi', store)).toEqual(['OpenRouter (key)', 'Anthropic (key)', 'Google Gemini (key)', 'LM Studio', 'Gateway'])
    expect(keyedProviders('claude', store)).toEqual([])
  })
})
