// API keys and custom endpoints that tri-agent hands to the agents.
//
// Keys are stored encrypted by the main process (electron/api-keys.ts) and
// reach an agent only through its environment when it starts, using each
// CLI's own variable names. A custom endpoint (any OpenAI-compatible API:
// a gateway, LM Studio, Ollama, vLLM...) becomes a provider in opencode's
// inline config (OPENCODE_CONFIG_CONTENT) and in pi's models.json, both of
// which point at an env var for the key, so the key is never written to
// either agent's files.
//
// Pure functions only, so this can be unit tested and used by the renderer.
import type { AgentId } from './chat'

export interface ProviderDef {
  id: string
  name: string
  /** Env vars each agent reads this provider's key from. */
  env: Partial<Record<AgentId, string[]>>
  /** Where to create a key. */
  keyUrl: string
  placeholder?: string
}

export const PROVIDERS: ProviderDef[] = [
  {
    id: 'anthropic', name: 'Anthropic', keyUrl: 'https://console.anthropic.com/settings/keys', placeholder: 'sk-ant-...',
    // Claude only gets it when the user ticks "use for claude too" (see apiKeyEnv).
    env: { opencode: ['ANTHROPIC_API_KEY'], pi: ['ANTHROPIC_API_KEY'], claude: ['ANTHROPIC_API_KEY'] },
  },
  { id: 'openai', name: 'OpenAI', keyUrl: 'https://platform.openai.com/api-keys', placeholder: 'sk-...', env: { opencode: ['OPENAI_API_KEY'], pi: ['OPENAI_API_KEY'] } },
  {
    id: 'google', name: 'Google Gemini', keyUrl: 'https://aistudio.google.com/apikey',
    env: { opencode: ['GOOGLE_GENERATIVE_AI_API_KEY'], pi: ['GEMINI_API_KEY'] },
  },
  { id: 'openrouter', name: 'OpenRouter', keyUrl: 'https://openrouter.ai/keys', placeholder: 'sk-or-...', env: { opencode: ['OPENROUTER_API_KEY'], pi: ['OPENROUTER_API_KEY'] } },
  { id: 'opencode', name: 'OpenCode Zen', keyUrl: 'https://opencode.ai/auth', env: { opencode: ['OPENCODE_API_KEY'], pi: ['OPENCODE_API_KEY'] } },
  { id: 'deepseek', name: 'DeepSeek', keyUrl: 'https://platform.deepseek.com/api_keys', env: { opencode: ['DEEPSEEK_API_KEY'], pi: ['DEEPSEEK_API_KEY'] } },
  { id: 'xai', name: 'xAI', keyUrl: 'https://console.x.ai', env: { opencode: ['XAI_API_KEY'], pi: ['XAI_API_KEY'] } },
  { id: 'groq', name: 'Groq', keyUrl: 'https://console.groq.com/keys', env: { opencode: ['GROQ_API_KEY'], pi: ['GROQ_API_KEY'] } },
  { id: 'mistral', name: 'Mistral', keyUrl: 'https://console.mistral.ai/api-keys', env: { opencode: ['MISTRAL_API_KEY'], pi: ['MISTRAL_API_KEY'] } },
]

export const providerDef = (id: string) => PROVIDERS.find((p) => p.id === id)

/** A saved key, as the renderer sees it: never the key itself. */
export interface ApiKeyInfo {
  provider: string
  /** Last 4 characters, to tell keys apart. */
  hint: string
  /** Anthropic only: also give it to Claude Code (bills the API instead of a subscription). */
  useForClaude?: boolean
}

/** A custom OpenAI-compatible endpoint, as the renderer sees it. */
export interface EndpointInfo {
  /** Provider id the agents see, e.g. "lmstudio". Models are "<id>/<model>". */
  id: string
  name: string
  baseUrl: string
  models: string[]
  hasKey: boolean
  hint?: string
}

export interface KeysView {
  keys: ApiKeyInfo[]
  endpoints: EndpointInfo[]
  /** False when Windows can't encrypt here, so nothing can be saved. */
  canSave: boolean
}

/** What the main process keeps (decrypted, in memory). */
export interface KeyStore {
  keys: { provider: string; key: string; useForClaude?: boolean }[]
  endpoints: { id: string; name: string; baseUrl: string; key?: string; models: string[] }[]
}

/** Provider id for an endpoint name: lowercase letters, digits and dashes. */
export function endpointId(name: string, taken: string[] = []): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'custom'
  // Don't shadow a built-in provider: its models would be replaced.
  const builtIn = new Set([...PROVIDERS.map((p) => p.id), 'amazon-bedrock', 'azure', 'github-copilot', 'google-vertex'])
  const stem = builtIn.has(base) ? `${base}-custom` : base
  let id = stem
  for (let n = 2; builtIn.has(id) || taken.includes(id); n++) id = `${stem}-${n}`
  return id
}

/** Check an endpoint URL; returns it without a trailing slash, or throws. */
export function normalizeBaseUrl(url: string): string {
  let u: URL
  try { u = new URL(url.trim()) } catch { throw new Error("that isn't a valid URL") }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('the URL must start with http:// or https://')
  if (u.username || u.password) throw new Error("put the key in the key box, not in the URL")
  return u.toString().replace(/\/+$/, '')
}

/** Model ids from a comma, space or newline separated list. */
export function parseModelList(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))]
}

/** Env var that carries an endpoint's key to the agents. */
export const endpointKeyVar = (id: string) => `TRIAGENT_KEY_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`

const last4 = (key: string) => key.slice(-4)

export function keysView(store: KeyStore, canSave: boolean): KeysView {
  return {
    canSave,
    keys: store.keys.map((k) => ({ provider: k.provider, hint: last4(k.key), useForClaude: k.useForClaude || undefined })),
    endpoints: store.endpoints.map((e) => ({
      id: e.id, name: e.name, baseUrl: e.baseUrl, models: e.models, hasKey: !!e.key, hint: e.key ? last4(e.key) : undefined,
    })),
  }
}

/** opencode config that adds the custom endpoints as providers. */
export function opencodeConfig(store: KeyStore): Record<string, unknown> | null {
  if (!store.endpoints.length) return null
  const provider: Record<string, unknown> = {}
  for (const e of store.endpoints) {
    provider[e.id] = {
      npm: '@ai-sdk/openai-compatible',
      name: e.name,
      options: {
        baseURL: e.baseUrl,
        // opencode substitutes {env:NAME} when it loads the config.
        ...(e.key ? { apiKey: `{env:${endpointKeyVar(e.id)}}` } : {}),
      },
      models: Object.fromEntries(e.models.map((m) => [m, { name: m }])),
    }
  }
  return { provider }
}

/**
 * pi's models.json with the custom endpoints merged in. `existing` is the
 * file's current content (pi users can add their own providers there);
 * `managed` are the provider ids tri-agent wrote last time, which are
 * replaced. Returns the new file content.
 */
export function piModelsJson(existing: string | null, store: KeyStore, managed: string[]): string {
  let doc: any = {}
  try { doc = existing ? JSON.parse(existing) : {} } catch { doc = {} }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) doc = {}
  const providers: Record<string, unknown> = doc.providers && typeof doc.providers === 'object' ? { ...doc.providers } : {}
  for (const id of managed) delete providers[id]
  for (const e of store.endpoints) {
    providers[e.id] = {
      name: e.name,
      baseUrl: e.baseUrl,
      api: 'openai-completions',
      // pi resolves "$NAME" from the environment. Local servers often need no
      // key, but pi wants one, so send a dummy there.
      apiKey: e.key ? `$${endpointKeyVar(e.id)}` : 'none',
      models: e.models.map((id) => ({ id, name: id })),
    }
  }
  return JSON.stringify({ ...doc, providers }, null, 2) + '\n'
}

/** Env vars that give one agent the saved keys and endpoints. */
export function apiKeyEnv(agent: AgentId, store: KeyStore): Record<string, string> {
  const env: Record<string, string> = {}
  for (const k of store.keys) {
    if (agent === 'claude' && !(k.provider === 'anthropic' && k.useForClaude)) continue
    for (const name of providerDef(k.provider)?.env[agent] ?? []) env[name] = k.key
  }
  if (agent !== 'claude') {
    for (const e of store.endpoints) if (e.key) env[endpointKeyVar(e.id)] = e.key
  }
  if (agent === 'opencode') {
    const cfg = opencodeConfig(store)
    if (cfg) env.OPENCODE_CONFIG_CONTENT = JSON.stringify(cfg)
  }
  return env
}

/** Names of providers an agent gets keys for, for the chat's sign-in button. */
export function keyedProviders(agent: AgentId, store: KeyStore): string[] {
  const names: string[] = []
  for (const k of store.keys) {
    if (agent === 'claude' && !(k.provider === 'anthropic' && k.useForClaude)) continue
    if (providerDef(k.provider)?.env[agent]) names.push(`${providerDef(k.provider)!.name} (key)`)
  }
  if (agent !== 'claude') for (const e of store.endpoints) names.push(e.name)
  return names
}
