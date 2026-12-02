// Conversations are stored by the app itself (one JSON file each under
// userData/history) so the sidebar works the same for every agent and a past
// chat can be shown without asking the agent to replay it.
import * as fs from 'fs'
import * as path from 'path'
import { randomUUID } from 'crypto'
import type { Conversation, ConversationMeta } from '../shared/chat'

export class HistoryStore {
  constructor(private dir: string, private onChange: () => void = () => {}) {
    fs.mkdirSync(dir, { recursive: true })
  }

  newId(): string {
    return randomUUID()
  }

  list(): ConversationMeta[] {
    let names: string[] = []
    try { names = fs.readdirSync(this.dir) } catch { return [] }
    const metas: ConversationMeta[] = []
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const conv = this.read(path.join(this.dir, name))
      if (conv) metas.push(conv.meta)
    }
    return metas.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  load(id: string): Conversation | null {
    if (!isSafeId(id)) return null
    return this.read(this.file(id))
  }

  save(conv: Conversation) {
    if (!isSafeId(conv.meta.id)) throw new Error('bad conversation id')
    // Write then rename so a crash mid-write never leaves a truncated file.
    const target = this.file(conv.meta.id)
    const tmp = target + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(conv))
    fs.renameSync(tmp, target)
    this.onChange()
  }

  delete(id: string) {
    if (!isSafeId(id)) return
    try { fs.unlinkSync(this.file(id)) } catch {}
    this.onChange()
  }

  private file(id: string) {
    return path.join(this.dir, `${id}.json`)
  }

  private read(file: string): Conversation | null {
    try {
      const conv = JSON.parse(fs.readFileSync(file, 'utf8')) as Conversation
      return conv?.meta?.id && Array.isArray(conv.items) ? conv : null
    } catch {
      return null
    }
  }
}

function isSafeId(id: string): boolean {
  return /^[A-Za-z0-9-]{1,64}$/.test(id)
}
