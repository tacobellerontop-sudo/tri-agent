import type { ChatEvent, Conversation, ConversationMeta, ModelOption, UsageInfo } from '../../shared/chat'

declare global {

interface OpenResult {
  ok: boolean
  error?: string
  conversation?: Conversation
  busy?: boolean
}

interface ChatState {
  busy: boolean
  models: ModelOption[]
  model: string
  effort?: string
  title: string
  usage: UsageInfo
}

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

  // Chat
  chatNew:       (cfg: { agent: string; model: string; folder: string }) => Promise<OpenResult>
  chatOpen:      (id: string) => Promise<OpenResult>
  chatSend:      (text: string) => Promise<void>
  chatInterrupt: () => Promise<void>
  chatAnswer:    (requestId: string, optionId: string) => Promise<void>
  chatClose:     () => Promise<void>
  chatLogin:     () => Promise<{ ok: boolean; error?: string }>
  chatState:     () => Promise<ChatState | null>
  chatSetModel:  (model: string) => Promise<void>
  chatSetEffort: (effort: string) => Promise<void>
  onChatEvent:   (cb: (payload: { conversationId: string; event: ChatEvent }) => void) => () => void

  // History
  historyList:      () => Promise<ConversationMeta[]>
  historyDelete:    (id: string) => Promise<void>
  historyRename:    (id: string, title: string) => Promise<void>
  onHistoryChanged: (cb: () => void) => () => void

  // Installer
  checkInstalls:   ()                   => Promise<Record<string, boolean>>
  checkInstall:    (agentId: string)    => Promise<boolean>
  installAgent:    (agentId: string)    => Promise<InstallResult>
  cancelInstall:   ()                   => Promise<void>
  onInstallData:   (cb: (chunk: string) => void)         => () => void
  onInstallDone:   (cb: (r: InstallDoneEvent) => void)   => () => void
}

interface Window {
  electronAPI: ElectronAPI
}

}

export {}
