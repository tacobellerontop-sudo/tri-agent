import { app, BrowserWindow, ipcMain, dialog } from 'electron'
import { join } from 'path'
import { AgentRunner, isAgentId } from './agent-runner'
import { loadShellPath } from './shell-path'
import {
  checkAllInstalled,
  checkInstalled,
  installAgent,
  cancelInstall,
  type AgentId,
} from './installer'

process.env.APP_ROOT = join(__dirname, '..')

// Make CLIs installed via the user's shell profile visible to a GUI launch.
loadShellPath()

const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
const MAIN_DIST = join(process.env.APP_ROOT, 'dist-electron')
const RENDERER_DIST = join(process.env.APP_ROOT, 'dist')

let win: BrowserWindow | null = null
let runner: AgentRunner | null = null

function createWindow() {
  win = new BrowserWindow({
    width: 460,
    height: 560,
    minWidth: 400,
    minHeight: 480,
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
    win?.setSize(960, 700, true)
    win?.center()
  })

  ipcMain.handle('collapse-window', () => {
    win?.setSize(460, 560, true)
    win?.center()
  })

  // Agent control — inject userData so agent-runner can build sandbox paths
  // Returns { ok, error } instead of throwing so the launcher can show the
  // reason (e.g. the CLI isn't on PATH) rather than hanging on "launching...".
  ipcMain.handle('launch-agent', (_e, config: {
    agent: string; model: string; folder: string; args?: string[]; cols?: number; rows?: number
  }) => {
    runner?.kill()
    runner = null
    if (!win) return { ok: false, error: 'no window' }
    try {
      const next = new AgentRunner(win, { ...config, userData: app.getPath('userData') })
      next.start()
      runner = next
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // The renderer's terminal is subscribed: replay output buffered since launch.
  ipcMain.handle('attach-pty',  () => runner?.attach())

  ipcMain.handle('send-input',  (_e, data: string)              => runner?.write(data))
  ipcMain.handle('resize-pty',  (_e, cols: number, rows: number) => runner?.resize(cols, rows))
  ipcMain.handle('kill-agent',  () => { runner?.kill(); runner = null })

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
}

app.whenReady().then(() => {
  setupIpc()
  createWindow()

  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow()
  })
})

app.on('window-all-closed', () => {
  cancelInstall()
  runner?.kill()
  if (process.platform !== 'darwin') app.quit()
  win = null
})
