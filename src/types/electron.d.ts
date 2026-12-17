import type { ChatEvent, Conversation, ConversationMeta, ModelOption, PermissionModeOption, UsageInfo } from '../../shared/chat'
import type { DepsReport, SourcePref } from '../../shared/deps'
import type { UpdateStatus } from '../../shared/update'
import type { KeysView } from '../../shared/providers'

declare global {

interface OpenResult {
  ok: boolean
  error?: string
  conversation?: Conversation
  busy?: boolean
}

interface GitIdentity {
  login: string
  name?: string
  email?: string
}

interface ChatState {
  busy: boolean
  models: ModelOption[]
  model: string
  effort?: string
  title: string
  usage: UsageInfo
  modes: PermissionModeOption[]
  mode?: string
  account: { label: string | null; detail?: string }
  promptPreset?: string
  systemPrompt?: string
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
  chatNew:       (cfg: { agent: string; model: string; folder: string; promptPreset?: string; systemPrompt?: string }) => Promise<OpenResult>
  /** Opens the agent's cloud environment (claude.ai/code) in its own window. */
  openOnline:    (agent: string) => Promise<{ ok: boolean; error?: string }>
  chatOpen:      (id: string) => Promise<OpenResult>
  chatSend:      (text: string) => Promise<void>
  chatInterrupt: () => Promise<void>
  chatAnswer:    (requestId: string, optionId: string) => Promise<void>
  chatClose:     () => Promise<void>
  chatLogin:     () => Promise<{ ok: boolean; error?: string }>
  chatState:     () => Promise<ChatState | null>
  chatSetModel:  (model: string) => Promise<void>
  chatSetEffort: (effort: string) => Promise<void>
  chatSetMode:   (mode: string) => Promise<void>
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

  // Dependencies
  depsReport:     () => Promise<DepsReport>
  depsSetSource:  (target: string, pref: SourcePref) => Promise<DepsReport>
  depsOpenFolder: () => Promise<string>
  installTool:    (toolId: string) => Promise<InstallResult>

  // Updates
  updateStatus:   () => Promise<UpdateStatus>
  updateCheck:    () => Promise<void>
  updateApply:    () => Promise<void>
  onUpdateStatus: (cb: (s: UpdateStatus) => void) => () => void

  // Git sign-in
  gitAccount:      () => Promise<GitIdentity | null>
  gitSignIn:       (token: string) => Promise<{ ok: boolean; error?: string; account?: GitIdentity }>
  gitSignOut:      () => Promise<void>
  gitNewTokenPage: () => Promise<void>

  // API keys and custom endpoints
  keysView:           () => Promise<KeysView>
  keysSave:           (provider: string, key: string, useForClaude?: boolean) => Promise<KeysResult>
  keysRemove:         (provider: string) => Promise<KeysResult>
  keysSetClaude:      (on: boolean) => Promise<KeysResult>
  keysSaveEndpoint:   (input: { id?: string; name: string; baseUrl: string; key?: string | null; models: string[] }) => Promise<KeysResult>
  keysRemoveEndpoint: (id: string) => Promise<KeysResult>
  keysFetchModels:    (baseUrl: string, key?: string, id?: string) => Promise<{ ok: boolean; models?: string[]; error?: string }>
  keysOpenPage:       (provider: string) => Promise<void>
}

interface KeysResult {
  ok: boolean
  error?: string
  view: KeysView
}

interface Window {
  electronAPI: ElectronAPI
}

}

export {}
