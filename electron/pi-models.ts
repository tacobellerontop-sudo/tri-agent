// Keeps the custom endpoints in pi's models.json (in pi's sandboxed home)
// in step with tri-agent's saved endpoints. Electron-free for tests.
import * as fs from 'fs'
import * as path from 'path'
import { piModelsJson, type KeyStore } from '../shared/providers'

export function syncPiModels(home: string, store: KeyStore) {
  const modelsFile = path.join(home, '.pi', 'agent', 'models.json')
  const managedFile = path.join(home, '.tri-agent', 'pi-endpoints.json')
  let managed: string[] = []
  try { managed = JSON.parse(fs.readFileSync(managedFile, 'utf8')) } catch {}
  if (!Array.isArray(managed)) managed = []
  let existing: string | null = null
  try { existing = fs.readFileSync(modelsFile, 'utf8') } catch {}
  // A file pi users broke by hand: leave it for them to fix rather than replace it.
  if (existing?.trim()) {
    try { JSON.parse(existing) } catch { return }
  }
  // Nothing to add and nothing of ours to remove: leave pi's file alone.
  if (!store.endpoints.length && !managed.length) return
  const next = piModelsJson(existing, store, managed)
  if (next !== existing) {
    fs.mkdirSync(path.dirname(modelsFile), { recursive: true })
    fs.writeFileSync(modelsFile, next)
  }
  fs.mkdirSync(path.dirname(managedFile), { recursive: true })
  fs.writeFileSync(managedFile, JSON.stringify(store.endpoints.map((e) => e.id)))
}
