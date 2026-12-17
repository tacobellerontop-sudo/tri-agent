// End-to-end: the real opencode and pi CLIs, driven by tri-agent's own
// AgentRunner, against a fake OpenAI-compatible endpoint added the way the
// "custom endpoint" setting adds one. Opt in with the folder holding the
// `opencode` and `pi` executables:
//
//   TRI_E2E_AGENTS_BIN=/path/to/node_modules/.bin npx vitest run test/e2e
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { configureDeps } from '../../electron/deps'
import { AgentRunner, setAgentEnvHook } from '../../electron/agents/runner'
import { syncPiModels } from '../../electron/pi-models'
import { applyEvent, type ChatEvent, type ChatItem } from '../../shared/chat'
import { apiKeyEnv, type KeyStore } from '../../shared/providers'
import { REPLY, startFakeOpenAI, type FakeServer } from './fake-openai'

const BIN = process.env.TRI_E2E_AGENTS_BIN
const KEY = 'sk-e2e-test-key-1234'

describe.skipIf(!BIN)('real agents end to end', () => {
  let fake: FakeServer
  let tmp: string
  let store: KeyStore

  beforeAll(async () => {
    fake = await startFakeOpenAI(KEY)
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tri-e2e-'))
    fs.mkdirSync(path.join(tmp, 'project'))
    configureDeps(path.join(tmp, 'deps'))
    process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`
    store = {
      keys: [],
      endpoints: [{
        id: 'fake', name: 'Fake', baseUrl: fake.url, key: KEY,
        models: ['fake-model', 'fake-500', 'fake-401', 'fake-empty', 'fake-hang'],
      }],
    }
    setAgentEnvHook((agent, home) => {
      if (agent === 'pi') syncPiModels(home, store)
      return { ...apiKeyEnv(agent, store), PI_OFFLINE: '1' }
    })
  })

  afterAll(async () => {
    await fake?.close()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  /** Start an agent, send one prompt, and collect the transcript until `done` or the timeout. */
  async function run(agent: 'opencode' | 'pi', model: string, done: (items: ChatItem[], events: ChatEvent[]) => boolean, opts: { systemPrompt?: string; timeout?: number } = {}) {
    let items: ChatItem[] = []
    const events: ChatEvent[] = []
    let wake = () => {}
    const runner = new AgentRunner(
      { agent, model, folder: path.join(tmp, 'project'), userData: path.join(tmp, 'userData'), systemPrompt: opts.systemPrompt },
      (ev) => { events.push(ev); items = applyEvent(items, ev); wake() },
    )
    await runner.start()
    runner.prompt('hi')
    const deadline = Date.now() + (opts.timeout ?? 60_000)
    try {
      while (!done(items, events)) {
        if (Date.now() > deadline) throw new Error(`timed out; transcript: ${JSON.stringify(items).slice(0, 2000)}`)
        await new Promise<void>((r) => { wake = r; setTimeout(r, 250) })
      }
    } finally {
      runner.stop()
    }
    return { items, events }
  }

  const replyText = (items: ChatItem[]) => items.filter((i) => i.kind === 'assistant').map((i: any) => i.text).join('')
  const notices = (items: ChatItem[]) => items.filter((i) => i.kind === 'notice').map((i: any) => `${i.level}: ${i.text}`)
  const idleAfterReply = (items: ChatItem[], events: ChatEvent[]) =>
    replyText(items).includes('fake model') && events.some((e) => e.type === 'busy' && !e.busy)

  it('opencode replies through a custom endpoint and its key', async () => {
    const { items } = await run('opencode', 'fake/fake-model', idleAfterReply)
    expect(replyText(items)).toContain(REPLY)
  }, 90_000)

  it('opencode says it is retrying when the provider keeps failing', async () => {
    const { items } = await run('opencode', 'fake/fake-500', (i) => notices(i).some((n) => n.includes('retrying')))
    expect(notices(items).find((n) => n.includes('retrying'))).toMatch(/^info: opencode is retrying: upstream exploded \(next try in \d+s\)/)
  }, 90_000)

  it('opencode reports a rejected key', async () => {
    const { items } = await run('opencode', 'fake/fake-401', (i) => notices(i).some((n) => n.startsWith('error:')))
    expect(notices(items).join('\n')).toContain('Invalid API key')
  }, 90_000)

  it('pi replies through a custom endpoint, with the session instructions as a system prompt', async () => {
    const before = fake.requests.length
    const { items } = await run('pi', 'fake/fake-model', idleAfterReply, { systemPrompt: 'Always answer like a pirate.' })
    expect(replyText(items)).toContain(REPLY)
    const req = fake.requests.slice(before).find((r) => r.model === 'fake-model')
    const system = (req.messages ?? []).filter((m: any) => m.role === 'system' || m.role === 'developer').map((m: any) => JSON.stringify(m.content)).join('\n')
    expect(system).toContain('Always answer like a pirate.')
    const user = (req.messages ?? []).filter((m: any) => m.role === 'user').map((m: any) => JSON.stringify(m.content)).join('\n')
    expect(user).not.toContain('pirate')
  }, 90_000)

  it('pi shows its retries and when it gives up', async () => {
    const { items, events } = await run('pi', 'fake/fake-500', (i, e) => notices(i).some((n) => n.includes('gave up')) && e.some((x) => x.type === 'busy' && !x.busy), { timeout: 60_000 })
    const n = notices(items)
    expect(n.filter((x) => x.includes('pi is retrying'))).toHaveLength(3)
    expect(n.some((x) => x.startsWith('error: pi gave up'))).toBe(true)
    // Busy the whole time: no idle in between retries.
    expect(events.filter((e) => e.type === 'busy' && !e.busy)).toHaveLength(1)
  }, 90_000)

  it('pi says so when the model sends back nothing', async () => {
    const { items } = await run('pi', 'fake/fake-empty', (i) => notices(i).some((n) => n.includes('without a reply')))
    expect(notices(items).some((n) => n.includes('pi finished without a reply'))).toBe(true)
  }, 90_000)
})
