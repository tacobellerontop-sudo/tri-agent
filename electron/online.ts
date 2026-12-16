// The "Online" environment: Claude Code on the web (claude.ai/code) in its
// own tri-agent window. You sign in to claude.ai there and pick a GitHub
// repository; the session runs on Anthropic's cloud, not on this PC.
//
// Memory: nothing exists until you open Online, and closing the window ends
// its processes, so it then uses no memory at all. If the window stays
// minimized for a minute, its page is unloaded and reloads where you were
// when you bring it back. The title shows what all of tri-agent is using.
//
// The window uses its own persistent session (cookies under
// %APPDATA%\tri-agent\Partitions), so the claude.ai sign-in stays inside
// tri-agent and is removed when tri-agent is uninstalled.
import { app, BrowserWindow, session, shell, type Session } from 'electron'
import type { AgentId } from '../shared/chat'
import { ONLINE_URL, browserUserAgent, isBlockedTracker, staysInOnlineWindow } from '../shared/online'

const PARTITION = 'persist:online'
// Permissions claude.ai can use; anything else (camera, mic, location...) is refused.
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'notifications', 'fullscreen'])

const TITLE = 'tri-agent · claude online'
// How long the window may sit minimized before its page is unloaded.
const UNLOAD_AFTER_MS = 60_000
const METER_EVERY_MS = 5_000

let onlineWin: BrowserWindow | null = null
let unloadTimer: NodeJS.Timeout | null = null
let meterTimer: NodeJS.Timeout | null = null
// Where the page was when it was unloaded, to come back to.
let unloadedUrl: string | null = null

/**
 * Called before app ready. Each switch trades a little speed or isolation
 * for memory, which matters more here than in a general browser:
 * - No spare renderer: Chromium keeps one warm for the next page, but
 *   tri-agent opens few pages, so it's only memory.
 * - No site isolation: every cross-site iframe on claude.ai (sign-in,
 *   payments...) otherwise gets its own process of 50-100 MB. Measured with
 *   two such iframes, tri-agent went from 711 to 554 MB. The renderers stay
 *   sandboxed, and the online window only loads claude.ai and its sign-in pages.
 * - No back/forward cache: pages left during sign-in redirects aren't kept alive.
 * - No GPU acceleration: the GPU process is one of Electron's biggest on
 *   Windows, and both windows are mostly text.
 */
export function configureOnlineSwitches() {
  app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess,BackForwardCache')
  app.commandLine.appendSwitch('disable-site-isolation-trials')
  app.disableHardwareAcceleration()
}

const mb = (kb: number) => Math.round(kb / 1024)

/**
 * Memory used by tri-agent's processes, in MB (private memory where Windows
 * reports it): the claude.ai page, and everything else together.
 */
export function appMemory(pagePid?: number): { page: number; total: number } {
  let page = 0
  let total = 0
  for (const m of app.getAppMetrics()) {
    const kb = m.memory.privateBytes ?? m.memory.workingSetSize
    total += kb
    if (m.pid === pagePid) page += kb
  }
  return { page: mb(page), total: mb(total) }
}

function clearTimer(t: NodeJS.Timeout | null) {
  if (t) clearTimeout(t)
  return null
}

function showMemory() {
  meterTimer = clearTimer(meterTimer)
  if (!onlineWin || onlineWin.isDestroyed() || onlineWin.isMinimized()) return
  const { page, total } = appMemory(onlineWin.webContents.getOSProcessId())
  onlineWin.setTitle(`${TITLE} · ${total} MB in all (claude.ai page ${page} MB, rest of tri-agent ${total - page} MB)`)
  meterTimer = setTimeout(showMemory, METER_EVERY_MS)
}

// Unload the page (its renderer and the site's memory go away) but keep the window.
function unloadPage() {
  unloadTimer = null
  if (!onlineWin || onlineWin.isDestroyed() || !onlineWin.isMinimized() || unloadedUrl) return
  const url = onlineWin.webContents.getURL()
  unloadedUrl = staysInOnlineWindow(url) ? url : null
  if (!unloadedUrl) return
  onlineWin.webContents.session.flushStorageData()
  void onlineWin.webContents.loadURL('about:blank')
}

function reloadPage() {
  if (!onlineWin || onlineWin.isDestroyed() || !unloadedUrl) return
  const url = unloadedUrl
  unloadedUrl = null
  void onlineWin.webContents.loadURL(url)
}
let configured: Session | null = null

function onlineSession(): Session {
  const ses = session.fromPartition(PARTITION)
  if (configured === ses) return ses
  ses.setUserAgent(browserUserAgent(ses.getUserAgent()))
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)))
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission))
  // Analytics, ad and chat-widget scripts cost memory and frames and do nothing for you here.
  ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: isBlockedTracker(details.url) }))
  configured = ses
  return ses
}

function openExternal(url: string) {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
}

// Keep claude.ai and its sign-in pages in the window; send the rest to the browser.
function guard(wc: Electron.WebContents) {
  wc.setWindowOpenHandler(({ url }) => {
    if (staysInOnlineWindow(url)) {
      // Sign-in popups (Google, Apple, GitHub) share the window's session.
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      }
    }
    openExternal(url)
    return { action: 'deny' }
  })
  wc.on('did-create-window', (child) => guard(child.webContents))
  wc.on('will-navigate', (e, url) => {
    if (url === 'about:blank') return
    if (!staysInOnlineWindow(url)) {
      e.preventDefault()
      openExternal(url)
    }
  })
  wc.on('will-redirect', (e, url) => {
    if (url === 'about:blank') return
    if (!staysInOnlineWindow(url)) {
      e.preventDefault()
      openExternal(url)
    }
  })
}

export function openOnline(agent: AgentId): { ok: boolean; error?: string } {
  const url = ONLINE_URL[agent]
  if (!url) return { ok: false, error: `${agent} has no online environment` }

  if (onlineWin && !onlineWin.isDestroyed()) {
    if (onlineWin.isMinimized()) onlineWin.restore() // reloads an unloaded page
    onlineWin.focus()
    return { ok: true }
  }

  onlineWin = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 480,
    minHeight: 520,
    title: TITLE,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: {
      session: onlineSession(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: true,
    },
  })
  // Keep tri-agent's title rather than the page's.
  onlineWin.on('page-title-updated', (e) => e.preventDefault())
  onlineWin.on('minimize', () => {
    unloadTimer = clearTimer(unloadTimer)
    unloadTimer = setTimeout(unloadPage, UNLOAD_AFTER_MS)
  })
  onlineWin.on('restore', () => {
    unloadTimer = clearTimer(unloadTimer)
    reloadPage()
    showMemory()
  })
  onlineWin.on('closed', () => {
    unloadTimer = clearTimer(unloadTimer)
    meterTimer = clearTimer(meterTimer)
    unloadedUrl = null
    onlineWin = null
  })
  guard(onlineWin.webContents)
  void onlineWin.loadURL(url)
  showMemory()
  return { ok: true }
}

export function closeOnline() {
  if (onlineWin && !onlineWin.isDestroyed()) onlineWin.close()
  onlineWin = null
}
