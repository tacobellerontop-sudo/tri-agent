import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('electronAPI', {
  // Window
  minimize:       () => ipcRenderer.invoke('window-minimize'),
  close:          () => ipcRenderer.invoke('window-close'),
  maximize:       () => ipcRenderer.invoke('window-maximize'),
  pickFolder:     () => ipcRenderer.invoke('pick-folder'),
  expandWindow:   () => ipcRenderer.invoke('expand-window'),
  collapseWindow: () => ipcRenderer.invoke('collapse-window'),

  // Chat
  chatNew:       (cfg: { agent: string; model: string; folder: string }) => ipcRenderer.invoke('chat-new', cfg),
  chatOpen:      (id: string)                       => ipcRenderer.invoke('chat-open', id),
  chatSend:      (text: string)                     => ipcRenderer.invoke('chat-send', text),
  chatInterrupt: ()                                 => ipcRenderer.invoke('chat-interrupt'),
  chatAnswer:    (requestId: string, optionId: string) => ipcRenderer.invoke('chat-answer', requestId, optionId),
  chatClose:     ()                                 => ipcRenderer.invoke('chat-close'),
  chatLogin:     ()                                 => ipcRenderer.invoke('chat-login'),
  chatState:     ()                                 => ipcRenderer.invoke('chat-state'),
  chatSetModel:  (model: string)                    => ipcRenderer.invoke('chat-set-model', model),
  chatSetEffort: (effort: string)                   => ipcRenderer.invoke('chat-set-effort', effort),

  onChatEvent: (cb: (payload: { conversationId: string; event: unknown }) => void) => {
    const h = (_: Electron.IpcRendererEvent, p: { conversationId: string; event: unknown }) => cb(p)
    ipcRenderer.on('chat-event', h)
    return () => ipcRenderer.removeListener('chat-event', h)
  },

  // History
  historyList:   () => ipcRenderer.invoke('history-list'),
  historyDelete: (id: string) => ipcRenderer.invoke('history-delete', id),
  historyRename: (id: string, title: string) => ipcRenderer.invoke('history-rename', id, title),
  onHistoryChanged: (cb: () => void) => {
    const h = () => cb()
    ipcRenderer.on('history-changed', h)
    return () => ipcRenderer.removeListener('history-changed', h)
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
