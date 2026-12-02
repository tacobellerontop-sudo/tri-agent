import { describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { HistoryStore } from '../electron/history'

const meta = (id: string, updatedAt: number) => ({
  id, agent: 'claude' as const, model: 'default', folder: '/w', title: id, createdAt: 0, updatedAt,
})

describe('HistoryStore', () => {
  it('saves, lists newest first, loads and deletes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tri-hist-'))
    let changes = 0
    const store = new HistoryStore(dir, () => changes++)
    store.save({ meta: meta('a', 1), items: [] })
    store.save({ meta: meta('b', 2), items: [{ kind: 'user', id: 'user-0', text: 'hi' }] })
    fs.writeFileSync(path.join(dir, 'junk.json'), '{not json')
    expect(store.list().map((m) => m.id)).toEqual(['b', 'a'])
    expect(store.load('b')?.items).toHaveLength(1)
    store.delete('a')
    expect(store.list().map((m) => m.id)).toEqual(['b'])
    expect(changes).toBe(3)
  })

  it('rejects ids that could escape the folder', () => {
    const store = new HistoryStore(fs.mkdtempSync(path.join(os.tmpdir(), 'tri-hist-')))
    expect(store.load('../secret')).toBeNull()
    expect(() => store.save({ meta: meta('../x', 0), items: [] })).toThrow()
  })
})
