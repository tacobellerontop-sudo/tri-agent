import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('electronAPI', {
  // Window
  minimize:       () => ipcRenderer.invoke('window-minimize'),
  close:          () => ipcRenderer.invoke('window-close'),
  maximize:       () => ipcRenderer.invoke('window-maximize'),
  pickFolder:     () => ipcRenderer.invoke('pick-folder'),
  expandWindow:   () => ipcRenderer.invoke('expand-window'),
  collapseWindow: () => ipcRenderer.invoke('collapse-window'),

  // Agent
  launchAgent: (config: {
    agent: string; model: string; folder: string; args?: string[]; cols?: number; rows?: number
  }) => ipcRenderer.invoke('launch-agent', config) as Promise<{ ok: boolean; error?: string }>,

  attachPty:  ()                            => ipcRenderer.invoke('attach-pty'),

  sendInput:  (data: string)               => ipcRenderer.invoke('send-input', data),
  resizePty:  (cols: number, rows: number) => ipcRenderer.invoke('resize-pty', cols, rows),
  killAgent:  ()                            => ipcRenderer.invoke('kill-agent'),

  onPtyData: (cb: (data: string) => void) => {
    const h = (_: Electron.IpcRendererEvent, d: string) => cb(d)
    ipcRenderer.on('pty-data', h)
    return () => ipcRenderer.removeListener('pty-data', h)
  },

  onPtyExit: (cb: (code: number) => void) => {
    const h = (_: Electron.IpcRendererEvent, code: number) => cb(code)
    ipcRenderer.on('pty-exit', h)
    return () => ipcRenderer.removeListener('pty-exit', h)
  },

  // Installer
  checkInstalls: () =>
    ipcRenderer.invoke('check-installs') as Promise<Record<string, boolean>>,

  checkInstall: (agentId: string) =>
    ipcRenderer.invoke('check-install', agentId) as Promise<boolean>,

  installAgent: (agentId: string) =>
    ipcRenderer.invoke('install-agent', agentId) as Promise<{ success: boolean; error?: string }>,

  cancelInstall: () => ipcRenderer.invoke('cancel-install'),

  onInstallData: (cb: (chunk: string) => void) => {
    const h = (_: Electron.IpcRendererEvent, chunk: string) => cb(chunk)
    ipcRenderer.on('install-data', h)
    return () => ipcRenderer.removeListener('install-data', h)
  },

  onInstallDone: (cb: (result: { agentId: string; success: boolean; error?: string }) => void) => {
    const h = (_: Electron.IpcRendererEvent, r: any) => cb(r)
    ipcRenderer.on('install-done', h)
    return () => ipcRenderer.removeListener('install-done', h)
  },
})
