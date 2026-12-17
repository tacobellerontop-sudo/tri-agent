// Provider API keys and custom endpoints the user entered in tri-agent,
// stored in %APPDATA%\tri-agent\keys\keys.json (removed on uninstall) with
// every key encrypted by Electron's safeStorage (Windows DPAPI). Agents get
// them through their environment when they start; see shared/providers.ts.
import { net, safeStorage } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import type { AgentId } from '../shared/chat'
import { syncPiModels } from './pi-models'
import {
  apiKeyEnv, endpointId, keyedProviders, keysView, normalizeBaseUrl, providerDef,
  type KeyStore, type KeysView,
} from '../shared/providers'

let file: string | null = null
let store: KeyStore = { keys: [], endpoints: [] }

export function configureApiKeys(userData: string) {
  file = path.join(userData, 'keys', 'keys.json')
  store = load()
}

const canEncrypt = () => {
  try { return safeStorage.isEncryptionAvailable() } catch { return false }
}
const enc = (s: string) => safeStorage.encryptString(s).toString('base64')
const dec = (s: string) => safeStorage.decryptString(Buffer.from(s, 'base64'))

function load(): KeyStore {
  const out: KeyStore = { keys: [], endpoints: [] }
  let raw: any
  try { raw = JSON.parse(fs.readFileSync(file!, 'utf8')) } catch { return out }
  if (!canEncrypt()) return out
  for (const k of Array.isArray(raw?.keys) ? raw.keys : []) {
    try {
      if (providerDef(k.provider) && k.key) out.keys.push({ provider: k.provider, key: dec(k.key), useForClaude: !!k.useForClaude })
    } catch {}
  }
  for (const e of Array.isArray(raw?.endpoints) ? raw.endpoints : []) {
    try {
      if (typeof e.id !== 'string' || typeof e.baseUrl !== 'string') continue
      out.endpoints.push({
        id: e.id, name: String(e.name || e.id), baseUrl: e.baseUrl,
        key: e.key ? dec(e.key) : undefined,
        models: Array.isArray(e.models) ? e.models.map(String) : [],
      })
    } catch {}
  }
  return out
}

function save() {
  if (!canEncrypt()) throw new Error("Windows can't encrypt keys here, so they weren't saved")
  fs.mkdirSync(path.dirname(file!), { recursive: true })
  fs.writeFileSync(file!, JSON.stringify({
    keys: store.keys.map((k) => ({ provider: k.provider, key: enc(k.key), ...(k.useForClaude ? { useForClaude: true } : {}) })),
    endpoints: store.endpoints.map((e) => ({ id: e.id, name: e.name, baseUrl: e.baseUrl, models: e.models, ...(e.key ? { key: enc(e.key) } : {}) })),
  }, null, 2))
}

export const apiKeysView = (): KeysView => keysView(store, canEncrypt())

function checkKey(key: string): string {
  key = key.trim()
  if (key.length < 8 || /\s/.test(key)) throw new Error("that doesn't look like an API key")
  return key
}

export function saveApiKey(provider: string, key: string, useForClaude = false): KeysView {
  if (!providerDef(provider)) throw new Error(`unknown provider: ${provider}`)
  const k = { provider, key: checkKey(key), useForClaude: provider === 'anthropic' && useForClaude }
  const prev = store
  store = { ...store, keys: [...store.keys.filter((x) => x.provider !== provider), k] }
  try { save() } catch (e) { store = prev; throw e }
  return apiKeysView()
}

/** Change "use for claude" without re-entering the key. */
export function setUseForClaude(useForClaude: boolean): KeysView {
  const prev = store
  store = { ...store, keys: store.keys.map((k) => (k.provider === 'anthropic' ? { ...k, useForClaude } : k)) }
  try { save() } catch (e) { store = prev; throw e }
  return apiKeysView()
}

export function removeApiKey(provider: string): KeysView {
  store = { ...store, keys: store.keys.filter((k) => k.provider !== provider) }
  save()
  return apiKeysView()
}

export interface EndpointInput {
  /** Set when editing an existing endpoint. */
  id?: string
  name: string
  baseUrl: string
  /** Empty keeps the saved key when editing; null removes it. */
  key?: string | null
  models: string[]
}

export function saveEndpoint(input: EndpointInput): KeysView {
  const name = String(input.name ?? '').trim().slice(0, 60)
  if (!name) throw new Error('give the endpoint a name')
  const baseUrl = normalizeBaseUrl(String(input.baseUrl ?? ''))
  const models = [...new Set((input.models ?? []).map((m) => String(m).trim()).filter(Boolean))]
  if (!models.length) throw new Error('add at least one model id (or use "fetch models")')
  const existing = input.id ? store.endpoints.find((e) => e.id === input.id) : undefined
  const id = existing?.id ?? endpointId(name, store.endpoints.map((e) => e.id))
  const key = input.key === null ? undefined : input.key?.trim() ? checkKey(input.key) : existing?.key
  const ep = { id, name, baseUrl, key, models }
  const prev = store
  store = { ...store, endpoints: existing ? store.endpoints.map((e) => (e.id === id ? ep : e)) : [...store.endpoints, ep] }
  try { save() } catch (e) { store = prev; throw e }
  return apiKeysView()
}

export function removeEndpoint(id: string): KeysView {
  store = { ...store, endpoints: store.endpoints.filter((e) => e.id !== id) }
  save()
  return apiKeysView()
}

/**
 * Ask an OpenAI-compatible endpoint for its models (GET <base>/models).
 * `key` may be empty to use the saved key of endpoint `id`.
 */
export async function fetchEndpointModels(baseUrl: string, key?: string, id?: string): Promise<string[]> {
  const url = normalizeBaseUrl(baseUrl) + '/models'
  const token = key?.trim() || (id ? store.endpoints.find((e) => e.id === id)?.key : undefined)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 15_000)
  try {
    const res = await net.fetch(url, {
      headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: ctl.signal,
    })
    if (res.status === 401 || res.status === 403) throw new Error(`the endpoint rejected the key (HTTP ${res.status})`)
    if (!res.ok) throw new Error(`the endpoint answered HTTP ${res.status}`)
    const body: any = await res.json()
    const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : Array.isArray(body) ? body : []
    const ids = list.map((m: any) => (typeof m === 'string' ? m : m?.id ?? m?.name)).filter((m: unknown) => typeof m === 'string' && m)
    if (!ids.length) throw new Error('the endpoint listed no models; type the model ids instead')
    return [...new Set(ids as string[])].sort()
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error("the endpoint didn't answer within 15 seconds")
    throw e
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Env for an agent about to start, and the files it reads endpoints from:
 * pi's models.json in its sandboxed home gets the custom endpoints (with the
 * key as "$VAR", resolved from this env).
 */
export function agentKeyEnv(agent: AgentId, home: string): Record<string, string> {
  if (agent === 'pi' && home) {
    try { syncPiModels(home, store) } catch {}
  }
  return apiKeyEnv(agent, store)
}

/** Provider names an agent gets keys for, for the chat's sign-in button. */
export const agentKeyLabels = (agent: AgentId) => keyedProviders(agent, store)
