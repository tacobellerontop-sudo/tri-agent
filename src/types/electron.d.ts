interface InstallResult {
  success: boolean
  error?: string
}

interface InstallDoneEvent {
  agentId: string
  success: boolean
  error?: string
}

interface ElectronAPI {
  // Window
  minimize:       () => Promise<void>
  close:          () => Promise<void>
  maximize:       () => Promise<void>
  pickFolder:     () => Promise<string | null>
  expandWindow:   () => Promise<void>
  collapseWindow: () => Promise<void>

  // Agent
  launchAgent: (config: {
    agent: string
    model: string
    folder: string
    args?: string[]
    cols?: number
    rows?: number
  }) => Promise<{ ok: boolean; error?: string }>
  attachPty:  ()                            => Promise<void>
  sendInput:  (data: string)               => Promise<void>
  resizePty:  (cols: number, rows: number) => Promise<void>
  killAgent:  ()                            => Promise<void>
  onPtyData:  (cb: (data: string) => void) => () => void
  onPtyExit:  (cb: (code: number) => void) => () => void

  // Installer
  checkInstalls:   ()                   => Promise<Record<string, boolean>>
  checkInstall:    (agentId: string)    => Promise<boolean>
  installAgent:    (agentId: string)    => Promise<InstallResult>
  cancelInstall:   ()                   => Promise<void>
  onInstallData:   (cb: (chunk: string) => void)         => () => void
  onInstallDone:   (cb: (r: InstallDoneEvent) => void)   => () => void
}

declare interface Window {
  electronAPI: ElectronAPI
}
