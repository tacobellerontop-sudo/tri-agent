import { useState, useCallback, useEffect } from 'react'
import TitleBar from './components/TitleBar'
import Launcher from './components/Launcher'
import ChatView from './components/ChatView'
import Sidebar from './components/Sidebar'
import type { Conversation } from '../shared/chat'

export type Screen = 'launcher' | 'chat'

export interface AgentConfig {
  agent: 'claude' | 'pi' | 'opencode'
  model: string
  folder: string
  promptPreset?: string
  systemPrompt?: string
}

interface OpenChat {
  conversation: Conversation
  busy: boolean
  error: string | null
}

export default function App() {
  const [screen, setScreen] = useState<Screen>('launcher')
  const [open, setOpen] = useState<OpenChat | null>(null)
  const [hasHistory, setHasHistory] = useState(false)

  useEffect(() => {
    const check = () => window.electronAPI.historyList().then((l) => setHasHistory(l.length > 0))
    check()
    return window.electronAPI.onHistoryChanged(check)
  }, [])

  const enterChat = useCallback(async () => {
    await window.electronAPI.expandWindow()
    setScreen('chat')
  }, [])

  // Resolves to an error message if the agent couldn't start, else null.
  const handleLaunch = useCallback(async (cfg: AgentConfig): Promise<string | null> => {
    const res = await window.electronAPI.chatNew(cfg)
    if (!res.ok || !res.conversation) return res.error ?? 'failed to start agent'
    setOpen({ conversation: res.conversation, busy: false, error: null })
    await enterChat()
    return null
  }, [enterChat])

  const openChat = useCallback(async (id: string) => {
    if (open?.conversation.meta.id === id) return
    const res = await window.electronAPI.chatOpen(id)
    if (!res.conversation) return
    setOpen({ conversation: res.conversation, busy: !!res.busy, error: res.ok ? null : res.error ?? 'failed to start agent' })
  }, [open])

  const showHistory = useCallback(async () => {
    setOpen(null)
    await enterChat()
  }, [enterChat])

  const handleNew = useCallback(async () => {
    await window.electronAPI.chatClose()
    await window.electronAPI.collapseWindow()
    setOpen(null)
    setScreen('launcher')
  }, [])

  return (
    <div className="app">
      <TitleBar
        agentName={screen === 'chat' ? open?.conversation.meta.agent : undefined}
        onExit={screen === 'chat' ? handleNew : undefined}
      />
      <main className="main-content">
        {screen === 'launcher' && (
          <div key="launcher" className="screen-enter">
            <Launcher onLaunch={handleLaunch} onShowHistory={hasHistory ? showHistory : undefined} />
          </div>
        )}
        {screen === 'chat' && (
          <div key="chat" className="screen-enter chat-layout">
            <Sidebar activeId={open?.conversation.meta.id ?? null} onSelect={openChat} onNew={handleNew} />
            {open ? (
              <ChatView
                key={open.conversation.meta.id}
                conversation={open.conversation}
                initialBusy={open.busy}
                startError={open.error}
              />
            ) : (
              <div className="chat-placeholder">
                <div className="chat-empty-title">Pick a chat from the left</div>
                <div className="chat-empty-sub">or start a new one</div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
