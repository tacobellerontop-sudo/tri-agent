// Who an agent is signed in as, for the chat's sign-in button. Claude reports
// its account itself (initialize reply); opencode and pi only keep provider
// credentials on disk in the agent's sandboxed home, so read those.
import * as fs from 'fs'
import * as path from 'path'
import type { AgentId } from '../shared/chat'

export interface AccountLabel {
  /** Short text for the button, or null when not signed in. */
  label: string | null
  /** Longer text for the tooltip. */
  detail?: string
}

const PROVIDER_NAMES: Record<string, string> = {
  anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', 'github-copilot': 'GitHub Copilot',
  openrouter: 'OpenRouter', opencode: 'OpenCode Zen', xai: 'xAI', groq: 'Groq', mistral: 'Mistral',
  'amazon-bedrock': 'Bedrock', deepseek: 'DeepSeek', 'openai-codex': 'ChatGPT', 'google-gemini-cli': 'Gemini CLI',
}

const providerName = (id: string) => PROVIDER_NAMES[id] ?? id

/** Where each agent keeps provider credentials, relative to its home. */
const AUTH_FILES: Partial<Record<AgentId, string[]>> = {
  opencode: ['.local', 'share', 'opencode', 'auth.json'],
  pi: ['.pi', 'agent', 'auth.json'],
}

/**
 * Providers with stored credentials, from an auth.json keyed by provider id,
 * plus `extra`: providers tri-agent gives the agent a key or endpoint for.
 */
export function localAccount(agent: AgentId, home: string, extra: string[] = []): AccountLabel {
  const rel = AUTH_FILES[agent]
  if (!rel) return { label: null }
  let data: Record<string, any> = {}
  try {
    data = JSON.parse(fs.readFileSync(path.join(home, ...rel), 'utf8'))
  } catch {}
  if (!data || typeof data !== 'object') data = {}
  const entries = Object.entries(data).filter(([, v]) => v && typeof v === 'object')
  const names = [...entries.map(([id, v]) => `${providerName(id)}${v.type === 'oauth' ? ' (subscription)' : ''}`), ...extra]
  if (!names.length) return { label: null }
  return {
    label: names.length === 1 ? names[0] : `${names[0].replace(' (subscription)', '')} +${names.length - 1}`,
    detail: `Signed in to ${names.join(', ')}`,
  }
}

/** Claude's initialize reply carries an `account` object. */
export function claudeAccount(account: any): AccountLabel {
  if (!account || typeof account !== 'object') return { label: null }
  const plan = account.subscriptionType ? ` · ${account.subscriptionType}` : ''
  if (account.email) {
    return { label: account.email, detail: `Signed in as ${account.email}${account.organization ? ` (${account.organization})` : ''}${plan}` }
  }
  if (account.apiProvider && account.apiProvider !== 'firstParty') {
    const name = { bedrock: 'Bedrock', vertex: 'Vertex AI', foundry: 'Foundry', gateway: 'Gateway' }[account.apiProvider as string] ?? account.apiProvider
    return { label: name, detail: `Using Claude through ${name}` }
  }
  if (account.apiKeySource) return { label: 'API key', detail: `Using an API key (${account.apiKeySource})` }
  return { label: null }
}
