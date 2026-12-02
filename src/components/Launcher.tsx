import { useState, useEffect, useRef, useCallback } from 'react'
import type { AgentConfig } from '../App'
import type { DepStatus, DepsReport, Source } from '../../shared/deps'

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

  // Where each agent (and Node.js) comes from: this PC, or tri-agent's own copy
  const [deps,      setDeps]      = useState<DepsReport | null>(null)
  const [failed,    setFailed]    = useState<Partial<Record<AgentId, boolean>>>({})
  const [showLog,   setShowLog]   = useState(false)
  const [logLines,  setLogLines]  = useState<string[]>([])
  const [installing, setInstalling] = useState<AgentId | null>(null)
  const logRef = useRef<HTMLDivElement>(null)
  const unsubRef = useRef<(() => void) | null>(null)

  const refreshDeps = useCallback(async () => {
    const r = await window.electronAPI.depsReport()
    setDeps(r)
    return r
  }, [])

  // Look for installed agents on mount
  useEffect(() => { void refreshDeps() }, [refreshDeps])

  const statusOf = (id: AgentId): InstallStatus => {
    if (installing === id) return 'installing'
    if (!deps) return 'checking'
    if (deps.agents[id].active) return 'installed'
    return failed[id] ? 'error' : 'missing'
  }
  const status = {
    claude: statusOf('claude'), opencode: statusOf('opencode'), pi: statusOf('pi'),
  } as Record<AgentId, InstallStatus>

  const setSource = async (target: AgentId | 'node', source: Source) => {
    setDeps(await window.electronAPI.depsSetSource(target, source))
  }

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
    setLogLines([`installing a private copy of ${id} for tri-agent...\n`])
    setFailed((f) => ({ ...f, [id]: false }))

    // Stream install output
    const unsubData = window.electronAPI.onInstallData((chunk) => {
      setLogLines((l) => [...l, chunk])
    })
    unsubRef.current = unsubData

    const result = await window.electronAPI.installAgent(id)

    unsubData()
    unsubRef.current = null

    // npm can exit 0 while the command still isn't findable, so verify.
    let report = await refreshDeps()
    const found = result.success && !!report.agents[id].app
    if (found) {
      // Use the copy that was just installed.
      if (report.agents[id].active !== 'app') report = await window.electronAPI.depsSetSource(id, 'app')
      setDeps(report)
      setLogLines((l) => [...l, `\n✓ ${id} installed in tri-agent's folder\n`])
    } else if (result.success) {
      setLogLines((l) => [...l, `\n✗ npm finished but the ${id} command can't be found\n`])
      setFailed((f) => ({ ...f, [id]: true }))
    } else {
      setLogLines((l) => [...l, `\n✗ install failed: ${result.error ?? 'unknown error'}\n`])
      setFailed((f) => ({ ...f, [id]: true }))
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
  const selectedDeps = deps?.agents[agentId]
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

      {/* Where the selected agent comes from */}
      {!showLog && selectedDeps && (
        <SourcePicker
          label="source"
          dep={selectedDeps}
          systemName="this pc"
          appName="tri-agent copy"
          onPick={(src) => setSource(agentId, src)}
          disabled={installing !== null}
        />
      )}

      {/* Install banner — shown when the copy the user picked isn't there */}
      {(selectedStatus === 'missing' || selectedStatus === 'error') && selectedDeps && (
        selectedDeps.preferred === 'system' ? (
          <div className="install-banner">
            <span className="install-banner-text">{agentId} wasn't found on this PC</span>
            <button className="install-banner-btn" onClick={() => setSource(agentId, 'app')} disabled={installing !== null}>
              use tri-agent copy
            </button>
          </div>
        ) : (
          <div className="install-banner">
            <span className="install-banner-text">
              {selectedStatus === 'error'
                ? 'install failed'
                : `install ${agentId} into tri-agent's own folder (removed when you uninstall tri-agent)`}
            </span>
            <button
              className="install-banner-btn"
              onClick={() => startInstall(agentId)}
              disabled={installing !== null}
            >
              install
            </button>
          </div>
        )
      )}

      {selectedStatus === 'installing' && (
        <div className="install-banner installing">
          <span className="install-banner-spinner" />
          <span className="install-banner-text">installing {agentId}...</span>
          <button
            className="install-banner-btn cancel"
            onClick={async () => {
              await window.electronAPI.cancelInstall()
              setInstalling(null)
              setShowLog(false)
              void refreshDeps()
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

      {/* Node.js and git, plus where tri-agent keeps its own copies */}
      {!showLog && deps && (
        <RuntimeLine deps={deps} onPickNode={(src) => setSource('node', src)} disabled={installing !== null} />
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

// Two-way choice between the copy found on this PC and tri-agent's own.
function SourcePicker({ label, dep, systemName, appName, onPick, disabled }: {
  label: string
  dep: DepStatus
  systemName: string
  appName: string
  onPick: (s: Source) => void
  disabled?: boolean
}) {
  // An explicit choice stays highlighted even when its copy is missing.
  const selected = dep.preferred === 'auto' ? dep.active : dep.preferred
  const shown = selected ? dep[selected] : null
  return (
    <div className="launcher-section">
      <span className="launcher-label">{label}</span>
      <div className="source-toggle" role="radiogroup" aria-label={label}>
        <button
          role="radio"
          aria-checked={selected === 'system'}
          className={selected === 'system' ? 'on' : ''}
          onClick={() => onPick('system')}
          disabled={disabled || (!dep.system && selected !== 'system')}
          title={dep.system?.path ?? 'not found on this PC'}
        >
          {systemName}{dep.system ? '' : ' · not found'}
        </button>
        <button
          role="radio"
          aria-checked={selected === 'app'}
          className={selected === 'app' ? 'on' : ''}
          onClick={() => onPick('app')}
          disabled={disabled}
          title={dep.app?.path ?? 'not installed yet'}
        >
          {appName}{dep.app ? '' : ' · not installed'}
        </button>
      </div>
      {shown && <div className="source-path" title={shown.path}>{shown.path}</div>}
    </div>
  )
}

function RuntimeLine({ deps, onPickNode, disabled }: {
  deps: DepsReport
  onPickNode: (s: Source) => void
  disabled?: boolean
}) {
  const node = deps.node
  const active = node.active ? node[node.active] : null
  const other: Source | null = node.active === 'system' ? 'app' : node.active === 'app' && node.system ? 'system' : null
  return (
    <div className="runtime-line">
      <span title={active?.path ?? node.note}>
        node{' '}
        {active
          ? `${active.version ?? ''} · ${node.active === 'system' ? 'this pc' : 'tri-agent copy'}`
          : node.preferred === 'system'
            ? '· not found on this PC'
            : '· tri-agent will download its own copy when needed'}
      </span>
      {other && (
        <button className="runtime-link" onClick={() => onPickNode(other)} disabled={disabled}>
          {other === 'app' ? "use tri-agent's own" : "use this pc's"}
        </button>
      )}
      <span className="runtime-sep">·</span>
      <span title={deps.git?.path}>git {deps.git ? '✓' : '· not found'}</span>
      <span className="runtime-sep">·</span>
      <button className="runtime-link" onClick={() => window.electronAPI.depsOpenFolder()} title={deps.depsDir}>
        tri-agent's folder
      </button>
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
