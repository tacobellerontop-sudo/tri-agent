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
  chatNew:       (cfg: { agent: string; model: string; folder: string; promptPreset?: string; systemPrompt?: string }) => ipcRenderer.invoke('chat-new', cfg),
  openOnline:    (agent: string)                    => ipcRenderer.invoke('open-online', agent),
  chatOpen:      (id: string)                       => ipcRenderer.invoke('chat-open', id),
  chatSend:      (text: string)                     => ipcRenderer.invoke('chat-send', text),
  chatInterrupt: ()                                 => ipcRenderer.invoke('chat-interrupt'),
  chatAnswer:    (requestId: string, optionId: string) => ipcRenderer.invoke('chat-answer', requestId, optionId),
  chatClose:     ()                                 => ipcRenderer.invoke('chat-close'),
  chatLogin:     ()                                 => ipcRenderer.invoke('chat-login'),
  chatState:     ()                                 => ipcRenderer.invoke('chat-state'),
  chatSetModel:  (model: string)                    => ipcRenderer.invoke('chat-set-model', model),
  chatSetEffort: (effort: string)                   => ipcRenderer.invoke('chat-set-effort', effort),
  chatSetMode:   (mode: string)                     => ipcRenderer.invoke('chat-set-mode', mode),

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

  // Dependencies
  depsReport:     () => ipcRenderer.invoke('deps-report'),
  depsSetSource:  (target: string, pref: string) => ipcRenderer.invoke('deps-set-source', target, pref),
  depsOpenFolder: () => ipcRenderer.invoke('deps-open-folder'),

  // Updates
  updateStatus: () => ipcRenderer.invoke('update-status'),
  updateCheck:  () => ipcRenderer.invoke('update-check'),
  updateApply:  () => ipcRenderer.invoke('update-apply'),
  onUpdateStatus: (cb: (s: unknown) => void) => {
    const h = (_: Electron.IpcRendererEvent, s: unknown) => cb(s)
    ipcRenderer.on('update-status', h)
    return () => ipcRenderer.removeListener('update-status', h)
  },

  // Git sign-in
  gitAccount:      () => ipcRenderer.invoke('git-account'),
  gitSignIn:       (token: string) => ipcRenderer.invoke('git-sign-in', token),
  gitSignOut:      () => ipcRenderer.invoke('git-sign-out'),
  gitNewTokenPage: () => ipcRenderer.invoke('git-new-token-page'),

  // API keys and custom endpoints
  keysView:           () => ipcRenderer.invoke('keys-view'),
  keysSave:           (provider: string, key: string, useForClaude?: boolean) => ipcRenderer.invoke('keys-save', provider, key, useForClaude),
  keysRemove:         (provider: string) => ipcRenderer.invoke('keys-remove', provider),
  keysSetClaude:      (on: boolean) => ipcRenderer.invoke('keys-claude', on),
  keysSaveEndpoint:   (input: unknown) => ipcRenderer.invoke('keys-save-endpoint', input),
  keysRemoveEndpoint: (id: string) => ipcRenderer.invoke('keys-remove-endpoint', id),
  keysFetchModels:    (baseUrl: string, key?: string, id?: string) => ipcRenderer.invoke('keys-fetch-models', baseUrl, key, id),
  keysOpenPage:       (provider: string) => ipcRenderer.invoke('keys-open-page', provider),
  installTool:    (toolId: string) =>
    ipcRenderer.invoke('install-tool', toolId) as Promise<{ success: boolean; error?: string }>,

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
