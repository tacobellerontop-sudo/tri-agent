import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron'
import { join } from 'path'
import { isAgentId } from './agent-args'
import { ChatSession, setAccountExtras } from './chat-session'
import { setAgentEnvHook } from './agents/runner'
import {
  agentKeyEnv, agentKeyLabels, apiKeysView, configureApiKeys, fetchEndpointModels, removeApiKey, removeEndpoint,
  saveApiKey, saveEndpoint, setUseForClaude, type EndpointInput,
} from './api-keys'
import { providerDef } from '../shared/providers'
import { HistoryStore } from './history'
import { LOGIN_HINT, openLoginConsole } from './login'
import type { ChatEvent } from '../shared/chat'
import {
  checkAllInstalled,
  checkInstalled,
  installAgent,
  installToolTask,
  cancelInstall,
  type AgentId,
} from './installer'
import { configureDeps, defaultDepsDir, depsDir, isToolId, report as depsReport, setExtraAgentEnv, setPreference, type SourcePref } from './deps'
import { configureGitAccount, gitAccountEnv, gitIdentity, signInWithToken, signOut as gitSignOut } from './git-account'
import { NEW_TOKEN_URL } from './git-env'
import { closeOnline, configureOnlineSwitches, openOnline } from './online'
import { applyUpdate, checkNow, startUpdater, updateStatus } from './updater'

process.env.APP_ROOT = join(__dirname, '..')
configureOnlineSwitches()

const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
const MAIN_DIST = join(process.env.APP_ROOT, 'dist-electron')
const RENDERER_DIST = join(process.env.APP_ROOT, 'dist')

let win: BrowserWindow | null = null
let session: ChatSession | null = null
let history: HistoryStore

function createWindow() {
  win = new BrowserWindow({
    width: 460,
    height: 640,
    minWidth: 400,
    minHeight: 520,
    frame: false,
    transparent: false,
    backgroundColor: '#000000',
    resizable: true,
    webPreferences: {
      preload: join(MAIN_DIST, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  // Links in chat replies open in the system browser, never inside the app.
  const openExternal = (url: string) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) {
      e.preventDefault()
      openExternal(url)
    }
  })

  // The online window belongs to this one.
  win.on('closed', closeOnline)

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL)
  } else {
    win.loadFile(join(RENDERER_DIST, 'index.html'))
  }
}

function setupIpc() {
  // Window controls
  ipcMain.handle('window-minimize', () => win?.minimize())
  ipcMain.handle('window-close',    () => win?.close())
  ipcMain.handle('window-maximize', () => {
    win?.isMaximized() ? win.unmaximize() : win?.maximize()
  })

  // Folder picker
  ipcMain.handle('pick-folder', async () => {
    if (!win) return null
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
    })
    return result.canceled ? null : result.filePaths[0]
  })

  // Window resize animations
  ipcMain.handle('expand-window', () => {
    if (!win || win.isMaximized()) return
    win.setSize(1120, 740, true)
    win.center()
  })

  ipcMain.handle('collapse-window', () => {
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    win.setSize(460, 640, true)
    win.center()
  })

  // ── Chat ───────────────────────────────────────────
  // One conversation is open at a time. Its events stream to the renderer
  // tagged with the conversation id, so a late event from a chat the user
  // just left is ignored there.

  const sendEvent = (conversationId: string) => (event: ChatEvent) => {
    if (win && !win.isDestroyed()) win.webContents.send('chat-event', { conversationId, event })
  }

  const openSession = async (next: ChatSession) => {
    session?.close()
    session = next
    try {
      await next.start()
      return { ok: true as const, conversation: next.conv }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      // A past chat still opens read-only if its agent can't start.
      return { ok: false as const, error, conversation: next.conv }
    }
  }

  ipcMain.handle('chat-new', async (_e, cfg: { agent: string; model: string; folder: string; promptPreset?: string; systemPrompt?: string }) => {
    if (!isAgentId(cfg?.agent)) return { ok: false, error: `unknown agent: ${cfg?.agent}` }
    const now = Date.now()
    const id = history.newId()
    const promptPreset = typeof cfg?.promptPreset === 'string' ? cfg.promptPreset : undefined
    const systemPrompt = typeof cfg?.systemPrompt === 'string' ? cfg.systemPrompt : undefined
    const next = new ChatSession(
      {
        meta: {
          id,
          agent: cfg.agent,
          model: cfg.model || 'default',
          folder: cfg.folder,
          title: 'New chat',
          ...(promptPreset && promptPreset !== 'default' ? { promptPreset } : {}),
          ...(systemPrompt?.trim() ? { systemPrompt: systemPrompt.trim() } : {}),
          createdAt: now,
          updatedAt: now,
        },
        items: [],
      },
      history,
      app.getPath('userData'),
      sendEvent(id),
    )
    const res = await openSession(next)
    if (!res.ok) { session?.close(); session = null }
    return res
  })

  // Online: the agent runs in its provider's cloud, shown in its own window.
  ipcMain.handle('open-online', (_e, agent: string) => {
    if (!isAgentId(agent)) return { ok: false, error: `unknown agent: ${agent}` }
    return openOnline(agent)
  })

  ipcMain.handle('chat-open', async (_e, id: string) => {
    if (session?.id === id) return { ok: true, conversation: session.conv, busy: session.isBusy() }
    const conv = history.load(id)
    if (!conv) return { ok: false, error: 'That chat no longer exists.' }
    return openSession(new ChatSession(conv, history, app.getPath('userData'), sendEvent(id)))
  })

  ipcMain.handle('chat-send',       (_e, text: string) => session?.prompt(String(text ?? '')))
  ipcMain.handle('chat-interrupt',  () => session?.interrupt())
  ipcMain.handle('chat-answer',     (_e, requestId: string, optionId: string) => session?.answer(String(requestId), String(optionId)))
  ipcMain.handle('chat-close',      () => { session?.close(); session = null })
  ipcMain.handle('chat-state',      () => session?.state() ?? null)
  ipcMain.handle('chat-set-model',  (_e, model: string) => session?.setModel(String(model)))
  ipcMain.handle('chat-set-effort', (_e, effort: string) => session?.setEffort(String(effort)))
  ipcMain.handle('chat-set-mode',   (_e, mode: string) => session?.setMode(String(mode)))

  ipcMain.handle('chat-login', async () => {
    if (!session) return { ok: false, error: 'no chat open' }
    const agent = session.conv.meta.agent
    const res = await openLoginConsole(agent, app.getPath('userData'))
    if (res.ok) {
      session.markSignedIn()
      session.notice('info', LOGIN_HINT[agent])
    } else {
      session.notice('error', res.error ?? 'Could not open the sign-in window.')
    }
    return res
  })

  ipcMain.handle('history-list',   () => history.list())
  ipcMain.handle('history-rename', (_e, id: string, title: string) => {
    if (session?.id === id) return session.rename(String(title))
    const conv = history.load(String(id))
    const t = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!conv || !t) return
    conv.meta.title = t
    conv.meta.customTitle = true
    history.save(conv)
  })
  ipcMain.handle('history-delete', (_e, id: string) => {
    if (session?.id === id) { session.close(); session = null }
    history.delete(String(id))
  })

  // ── Installer ──────────────────────────────────────

  // Returns { claude: bool, opencode: bool, pi: bool }
  ipcMain.handle('check-installs', () => checkAllInstalled())

  // Re-check a single agent (called after install completes)
  ipcMain.handle('check-install', (_e, agentId: AgentId) =>
    isAgentId(agentId) ? checkInstalled(agentId) : false)

  // Stream install progress back via events; resolves when install is done
  ipcMain.handle('install-agent', (_e, agentId: AgentId) => {
    if (!isAgentId(agentId)) return { success: false, error: `unknown agent: ${agentId}` }
    return new Promise<{ success: boolean; error?: string }>((resolve) => {
      installAgent(
        agentId,
        (chunk) => win?.webContents.send('install-data', chunk),
        (success, err) => {
          win?.webContents.send('install-done', { agentId, success, error: err })
          resolve({ success, error: err })
        },
      )
    })
  })

  ipcMain.handle('cancel-install', () => cancelInstall())

  // ── Dependencies (system vs tri-agent's own copies) ─

  ipcMain.handle('deps-report', () => depsReport())

  ipcMain.handle('deps-set-source', (_e, target: string, pref: SourcePref) => {
    if (!isToolId(target) && !isAgentId(target)) throw new Error(`unknown dependency: ${target}`)
    setPreference(target, pref)
    return depsReport()
  })

  // Same progress events as install-agent
  ipcMain.handle('install-tool', (_e, toolId: string) => {
    if (!isToolId(toolId)) return { success: false, error: `unknown tool: ${toolId}` }
    return new Promise<{ success: boolean; error?: string }>((resolve) => {
      installToolTask(
        toolId,
        (chunk) => win?.webContents.send('install-data', chunk),
        (success, err) => resolve({ success, error: err }),
      )
    })
  })

  // ── Git sign-in (kept inside tri-agent) ────────────
  // A running chat keeps the env it started with; new chats pick up changes.
  ipcMain.handle('git-account', () => gitIdentity())
  ipcMain.handle('git-sign-in', async (_e, token: string) => {
    try {
      return { ok: true, account: await signInWithToken(String(token ?? '')) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('git-sign-out', () => gitSignOut())
  ipcMain.handle('git-new-token-page', () => shell.openExternal(NEW_TOKEN_URL))

  // ── API keys and custom endpoints (kept inside tri-agent) ──
  // Same as git: a running chat keeps the env it started with.
  const keysResult = async (fn: () => unknown) => {
    try {
      return { ok: true, view: await fn() }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), view: apiKeysView() }
    }
  }
  ipcMain.handle('keys-view',          () => apiKeysView())
  ipcMain.handle('keys-save',          (_e, provider: string, key: string, useForClaude?: boolean) => keysResult(() => saveApiKey(String(provider), String(key ?? ''), !!useForClaude)))
  ipcMain.handle('keys-remove',        (_e, provider: string) => keysResult(() => removeApiKey(String(provider))))
  ipcMain.handle('keys-claude',        (_e, on: boolean) => keysResult(() => setUseForClaude(!!on)))
  ipcMain.handle('keys-save-endpoint', (_e, input: EndpointInput) => keysResult(() => saveEndpoint(input)))
  ipcMain.handle('keys-remove-endpoint', (_e, id: string) => keysResult(() => removeEndpoint(String(id))))
  ipcMain.handle('keys-fetch-models',  async (_e, baseUrl: string, key?: string, id?: string) => {
    try {
      return { ok: true, models: await fetchEndpointModels(String(baseUrl ?? ''), key ? String(key) : undefined, id ? String(id) : undefined) }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('keys-open-page', (_e, provider: string) => {
    const url = providerDef(String(provider))?.keyUrl
    if (url) return shell.openExternal(url)
  })

  // ── Updates ────────────────────────────────────────
  ipcMain.handle('update-status', () => updateStatus())
  ipcMain.handle('update-check',  () => checkNow())
  ipcMain.handle('update-apply',  () => applyUpdate())

  ipcMain.handle('deps-open-folder', async () => {
    const { mkdirSync } = await import('fs')
    mkdirSync(depsDir(), { recursive: true })
    return shell.openPath(depsDir())
  })
}

app.whenReady().then(() => {
  configureDeps(defaultDepsDir(app.getPath('userData')))
  configureGitAccount(app.getPath('userData'))
  setExtraAgentEnv(gitAccountEnv)
  configureApiKeys(app.getPath('userData'))
  setAgentEnvHook(agentKeyEnv)
  setAccountExtras(agentKeyLabels)
  history = new HistoryStore(join(app.getPath('userData'), 'history'), () => {
    if (win && !win.isDestroyed()) win.webContents.send('history-changed')
  })
  setupIpc()
  createWindow()
  startUpdater((s) => { if (win && !win.isDestroyed()) win.webContents.send('update-status', s) })

  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow()
  })
})

app.on('window-all-closed', () => {
  cancelInstall()
  session?.close()
  session = null
  if (process.platform !== 'darwin') app.quit()
  win = null
})
