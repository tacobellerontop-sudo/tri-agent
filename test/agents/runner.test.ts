import { describe, expect, it } from 'vitest'
import { QuietWatch } from '../../electron/agents/runner'
import { sseParser } from '../../electron/agents/opencode-events'

describe('QuietWatch', () => {
  function setup() {
    let t = 0
    const notes: string[] = []
    const w = new QuietWatch('opencode', (s) => notes.push(s), 120_000, () => t)
    return { w, notes, at: (ms: number) => { t = ms } }
  }

  it('says so once when a busy agent goes quiet, and again after new activity', () => {
    const { w, notes, at } = setup()
    w.seen({ type: 'busy', busy: true })
    at(119_000); w.check()
    expect(notes).toEqual([])
    at(121_000); w.check(); w.check()
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatch(/^opencode hasn't sent anything for 2 minutes/)
    w.activity()
    at(250_000); w.check()
    expect(notes).toHaveLength(2)
  })

  it('stays silent while idle or while a card waits on the user', () => {
    const { w, notes, at } = setup()
    at(500_000); w.check()
    w.seen({ type: 'busy', busy: true })
    w.seen({ type: 'permission', requestId: 'p1', title: 'Allow?', options: [] })
    at(900_000); w.check()
    expect(notes).toEqual([])
    w.seen({ type: 'permission-resolved', requestId: 'p1', choice: 'yes' })
    at(1_100_000); w.check()
    expect(notes).toHaveLength(1)
  })
})

describe('sseParser', () => {
  it('parses JSON data events across chunk boundaries', () => {
    const got: any[] = []
    const feed = sseParser((e) => got.push(e))
    feed('data: {"type":"a"}\n\ndata: {"ty')
    feed('pe":"b"}\r\n\r\n: comment\n\ndata: not json\n\n')
    expect(got).toEqual([{ type: 'a' }, { type: 'b' }])
  })
})
