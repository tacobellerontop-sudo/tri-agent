// In-app updates from this repo's GitHub Releases (electron-updater reads the
// latest.yml the release workflow uploads).
//
// Installed builds download new versions in the background and offer a
// restart; the update also installs on the next quit. The portable .exe can't
// update itself, so it only says a new version exists and links to it.
// Updating reruns the NSIS uninstaller in "update" mode, which keeps
// tri-agent's tools, chats and sign-ins (see build/installer.nsh).
import { app, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateStatus } from '../shared/update'

const RELEASES_URL = 'https://github.com/tacobellerontop-sudo/tri-agent/releases/latest'
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000

let status: UpdateStatus = { state: 'idle', current: app.getVersion() }
let notify: (s: UpdateStatus) => void = () => {}

const isPortable = () => !!process.env.PORTABLE_EXECUTABLE_DIR

function set(next: Partial<UpdateStatus>) {
  status = { ...status, ...next }
  notify(status)
}

export function updateStatus(): UpdateStatus {
  return status
}

export function startUpdater(onChange: (s: UpdateStatus) => void) {
  notify = onChange
  // Dev runs have no app-update.yml and nothing to update.
  if (!app.isPackaged) {
    set({ state: 'unsupported' })
    return
  }

  autoUpdater.autoDownload = !isPortable()
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = null

  autoUpdater.on('checking-for-update', () => set({ state: 'checking', error: undefined }))
  autoUpdater.on('update-not-available', () => set({ state: 'idle' }))
  autoUpdater.on('update-available', (info) =>
    set({ state: isPortable() ? 'available' : 'downloading', version: info.version, percent: 0 }))
  autoUpdater.on('download-progress', (p) => set({ state: 'downloading', percent: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', (info) => set({ state: 'ready', version: info.version }))
  autoUpdater.on('error', (err) => set({ state: 'error', error: err?.message ?? String(err) }))

  const check = () => { autoUpdater.checkForUpdates().catch(() => {}) }
  setTimeout(check, 5000)
  setInterval(check, CHECK_EVERY_MS).unref()
}

export function checkNow() {
  if (app.isPackaged) autoUpdater.checkForUpdates().catch(() => {})
}

/** Restart into the downloaded version, or (portable) open the release page. */
export function applyUpdate() {
  if (status.state === 'ready') autoUpdater.quitAndInstall(false, true)
  else void shell.openExternal(RELEASES_URL)
}
