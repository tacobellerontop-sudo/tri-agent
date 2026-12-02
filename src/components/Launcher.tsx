import { useState, useEffect, useRef } from 'react'
import type { AgentConfig } from '../App'

type AgentId = 'claude' | 'opencode' | 'pi'
type InstallStatus = 'checking' | 'installed' | 'missing' | 'installing' | 'error'

const AGENTS = [
  {
    id: 'claude' as AgentId,
    icon: '◈',
    name: 'claude',
    desc: 'claude code',
    // Claude Code accepts aliases that track the latest model of each tier.
    models: ['default', 'opus', 'sonnet', 'haiku'],
  },
  {
    id: 'opencode' as AgentId,
    icon: '◉',
    name: 'opencode',
    desc: 'opencode',
    // opencode expects provider/model ids; "default" uses opencode's own config.
    models: ['default', 'anthropic/claude-sonnet-4-5', 'openai/gpt-4o', 'google/gemini-2.0-flash'],
  },
  {
    id: 'pi' as AgentId,
    icon: '◎',
    name: 'pi',
    desc: 'pi coding agent',
    models: ['default'],
  },
]

interface LauncherProps {
  onLaunch: (config: AgentConfig) => Promise<string | null>
  /** Shown as a link when there are past chats to go back to. */
  onShowHistory?: () => void
}

export default function Launcher({ onLaunch, onShowHistory }: LauncherProps) {
  const [agentId,  setAgentId]  = useState<AgentId>('claude')
  const [model,    setModel]    = useState(AGENTS[0].models[0])
  const [folder,   setFolder]   = useState('')
  const [busy,     setBusy]     = useState(false)
  const [launchError, setLaunchError] = useState<string | null>(null)

  // Install state
  const [status,    setStatus]    = useState<Record<AgentId, InstallStatus>>({
    claude: 'checking', opencode: 'checking', pi: 'checking',
  })
  const [showLog,   setShowLog]   = useState(false)
  const [logLines,  setLogLines]  = useState<string[]>([])
  const [installing, setInstalling] = useState<AgentId | null>(null)
  const logRef = useRef<HTMLDivElement>(null)
  const unsubRef = useRef<(() => void) | null>(null)

  // Check all installs on mount
  useEffect(() => {
    window.electronAPI.checkInstalls().then((results) => {
      setStatus({
        claude:   results.claude   ? 'installed' : 'missing',
        opencode: results.opencode ? 'installed' : 'missing',
        pi:       results.pi       ? 'installed' : 'missing',
      })
    })
  }, [])

  // Scroll log to bottom on new lines
  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight
    }
  }, [logLines])

  const selectAgent = (id: AgentId) => {
    setAgentId(id)
    setLaunchError(null)
    setModel(AGENTS.find((a) => a.id === id)!.models[0])
  }

  const pickFolder = async () => {
    const path = await window.electronAPI.pickFolder()
    if (path) setFolder(path)
  }

  const startInstall = async (id: AgentId) => {
    setInstalling(id)
    setShowLog(true)
    setLogLines([`installing ${id}...\n`])
    setStatus((s) => ({ ...s, [id]: 'installing' }))

    // Stream install output
    const unsubData = window.electronAPI.onInstallData((chunk) => {
      setLogLines((l) => [...l, chunk])
    })
    unsubRef.current = unsubData

    const result = await window.electronAPI.installAgent(id)

    unsubData()
    unsubRef.current = null

    // npm can exit 0 while the command still isn't findable, so verify.
    const found = result.success && await window.electronAPI.checkInstall(id)
    if (found) {
      setLogLines((l) => [...l, `\n✓ ${id} installed successfully\n`])
      setStatus((s) => ({ ...s, [id]: 'installed' }))
    } else if (result.success) {
      setLogLines((l) => [...l, `\n✗ npm finished but the ${id} command can't be found\n`])
      setStatus((s) => ({ ...s, [id]: 'error' }))
    } else {
      setLogLines((l) => [...l, `\n✗ install failed: ${result.error ?? 'unknown error'}\n`])
      setStatus((s) => ({ ...s, [id]: 'error' }))
    }
    setInstalling(null)
  }

  const dismissLog = () => {
    setShowLog(false)
    setLogLines([])
  }

  const launch = async () => {
    if (!folder || busy) return
    setBusy(true)
    setLaunchError(null)
    const err = await onLaunch({ agent: agentId, model, folder })
    if (err) {
      setLaunchError(err)
      setBusy(false)
    }
  }

  const selectedAgent = AGENTS.find((a) => a.id === agentId)!
  const selectedStatus = status[agentId]
  const canLaunch = !!folder && !busy && selectedStatus === 'installed'

  return (
    <div className="launcher">
      <div className="launcher-header">
        <h1 className="launcher-title">tri-agent</h1>
        <p className="launcher-subtitle">pick an agent and start building</p>
      </div>

      {/* Agent grid */}
      <div className="launcher-section">
        <span className="launcher-label">agent</span>
        <div className="agent-grid">
          {AGENTS.map((a) => (
            <button
              key={a.id}
              className={`agent-card ${agentId === a.id ? 'selected' : ''}`}
              onClick={() => selectAgent(a.id)}
            >
              <span className="agent-icon">{a.icon}</span>
              <span className="agent-name">{a.name}</span>
              <span className="agent-desc">{a.desc}</span>
              <StatusPip status={status[a.id]} />
            </button>
          ))}
        </div>
      </div>

      {/* Install banner — shown when selected agent isn't installed */}
      {(selectedStatus === 'missing' || selectedStatus === 'error') && (
        <div className="install-banner">
          <span className="install-banner-text">
            {selectedStatus === 'error' ? `install failed` : `${agentId} is not installed`}
          </span>
          <button
            className="install-banner-btn"
            onClick={() => startInstall(agentId)}
            disabled={installing !== null}
          >
            install
          </button>
        </div>
      )}

      {selectedStatus === 'installing' && (
        <div className="install-banner installing">
          <span className="install-banner-spinner" />
          <span className="install-banner-text">installing {agentId}...</span>
          <button
            className="install-banner-btn cancel"
            onClick={async () => {
              await window.electronAPI.cancelInstall()
              setStatus((s) => ({ ...s, [agentId]: 'missing' }))
              setInstalling(null)
              setShowLog(false)
            }}
          >
            cancel
          </button>
        </div>
      )}

      {/* Install log panel */}
      {showLog && (
        <div className="install-log-wrap">
          <div className="install-log-header">
            <span>install log</span>
            {!installing && (
              <button className="install-log-close" onClick={dismissLog}>dismiss</button>
            )}
          </div>
          <div className="install-log" ref={logRef}>
            {logLines.join('')}
          </div>
        </div>
      )}

      {/* Model select — only when installed */}
      {!showLog && selectedStatus === 'installed' && (
        <div className="launcher-section">
          <span className="launcher-label">model</span>
          <div className="model-select">
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              {selectedAgent.models.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Folder picker — only when installed */}
      {!showLog && selectedStatus === 'installed' && (
        <div className="launcher-section">
          <span className="launcher-label">folder</span>
          <div className="folder-picker">
            <div className={`folder-path ${folder ? '' : 'empty'}`}>
              {folder || 'no folder selected'}
            </div>
            <button className="folder-btn" onClick={pickFolder}>browse</button>
          </div>
        </div>
      )}

      {!showLog && launchError && (
        <div className="install-banner launch-error" role="alert">
          <span className="install-banner-text">couldn't start {agentId}: {launchError}</span>
        </div>
      )}

      {/* Launch button */}
      {!showLog && (
        <div className="launch-area">
          <button
            className="launch-btn"
            disabled={!canLaunch}
            onClick={launch}
          >
            {busy ? 'launching...' : selectedStatus === 'checking' ? 'checking...' : 'launch →'}
          </button>
          {onShowHistory && (
            <button className="history-link" onClick={onShowHistory}>past chats</button>
          )}
        </div>
      )}
    </div>
  )
}

// Small pip showing install status on each agent card
function StatusPip({ status }: { status: InstallStatus }) {
  const cls = {
    checking:   'pip-checking',
    installed:  'pip-ok',
    missing:    'pip-missing',
    installing: 'pip-installing',
    error:      'pip-error',
  }[status]

  return <span className={`agent-pip ${cls}`} title={status} />
}
