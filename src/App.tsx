import { useState, useCallback } from 'react'
import TitleBar from './components/TitleBar'
import Launcher from './components/Launcher'
import Chat from './components/Chat'

export type Screen = 'launcher' | 'chat'

export interface AgentConfig {
  agent: 'claude' | 'pi' | 'opencode'
  model: string
  folder: string
}

export default function App() {
  const [screen, setScreen] = useState<Screen>('launcher')
  const [config, setConfig] = useState<AgentConfig | null>(null)

  // Resolves to an error message if the agent couldn't start, else null.
  const handleLaunch = useCallback(async (cfg: AgentConfig): Promise<string | null> => {
    const res = await window.electronAPI.launchAgent(cfg)
    if (!res.ok) return res.error ?? 'failed to start agent'
    setConfig(cfg)
    await window.electronAPI.expandWindow()
    setScreen('chat')
    return null
  }, [])

  const handleExit = useCallback(async () => {
    await window.electronAPI.killAgent()
    await window.electronAPI.collapseWindow()
    setConfig(null)
    setScreen('launcher')
  }, [])

  return (
    <div className="app">
      <TitleBar
        agentName={config?.agent}
        onExit={screen === 'chat' ? handleExit : undefined}
      />
      <main className="main-content">
        {screen === 'launcher' && (
          <div key="launcher" className="screen-enter">
            <Launcher onLaunch={handleLaunch} />
          </div>
        )}
        {screen === 'chat' && config && (
          <div key="chat" className="screen-enter">
            <Chat config={config} />
          </div>
        )}
      </main>
    </div>
  )
}
