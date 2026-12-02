// Signing in needs each CLI's own interactive flow (browser OAuth, provider
// pickers...). Open it in a separate console window that uses the agent's
// sandboxed home, so the credentials land where the chat process looks.
import { spawn } from 'child_process'
import type { AgentId } from '../shared/chat'
import { resolveAgent } from './deps'
import { quoteCmdArg } from './agent-args'
import { agentEnv } from './agents/runner'

const LOGIN_ARGS: Record<AgentId, string[]> = {
  claude:   ['auth', 'login'],
  opencode: ['auth', 'login'],
  pi:       [], // interactive pi; the user types /login
}

export const LOGIN_HINT: Record<AgentId, string> = {
  claude:   'A console window opened to sign in to Claude. Finish there, then send your message again.',
  opencode: 'A console window opened to add a provider to opencode. Finish there, then send your message again.',
  pi:       'A console window opened with pi. Type /login there, pick a provider, then close it and send your message again.',
}

export async function openLoginConsole(agent: AgentId, userData: string): Promise<{ ok: boolean; error?: string }> {
  const resolved = await resolveAgent(agent)
  if (!resolved) return { ok: false, error: `${agent} isn't installed` }
  const exe = resolved.exe
  const env = agentEnv(agent, userData, resolved)
  const cwd = env.USERPROFILE || env.HOME || undefined

  if (process.platform !== 'win32') {
    const cmd = [exe, ...LOGIN_ARGS[agent]].join(' ')
    return { ok: false, error: `Sign-in windows are only supported on Windows. Run this in a terminal: HOME="${env.HOME}" ${cmd}` }
  }

  // `start "title" <cmd>` opens a new console window. The /k shell keeps the
  // window open after the CLI exits, so any error stays readable.
  const line = ['start', '"tri-agent sign-in"', 'cmd', '/k', [exe, ...LOGIN_ARGS[agent]].map(quoteCmdArg).join(' ')].join(' ')
  try {
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      cwd,
      env,
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true,
    })
    child.on('error', () => {})
    child.unref()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
