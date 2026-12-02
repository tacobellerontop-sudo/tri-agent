import { useEffect, useState } from 'react'
import type { UpdateStatus } from '../../shared/update'

interface TitleBarProps {
  agentName?: string
  onExit?: () => void
}

export default function TitleBar({ agentName, onExit }: TitleBarProps) {
  return (
    <div className="titlebar">
      <div className="titlebar-left">
        <div className="titlebar-logo" aria-hidden>
          <div className="titlebar-logo-dot" />
          <div className="titlebar-logo-dot" />
          <div className="titlebar-logo-dot" />
          <div className="titlebar-logo-dot" />
        </div>
        <span className="titlebar-name">tri-agent</span>
        {agentName && (
          <span className="titlebar-agent-badge">/ {agentName}</span>
        )}
      </div>

      <div className="titlebar-controls">
        <UpdatePill />
        {onExit && (
          <button
            className="titlebar-btn"
            onClick={onExit}
            title="Return to launcher"
          >
            ←
          </button>
        )}
        <button
          className="titlebar-btn"
          onClick={() => window.electronAPI.minimize()}
          title="Minimize"
        >
          −
        </button>
        <button
          className="titlebar-btn close"
          onClick={() => window.electronAPI.close()}
          title="Close"
        >
          ×
        </button>
      </div>
    </div>
  )
}

/** Shows a new version: download progress, then a restart button. Hidden otherwise. */
function UpdatePill() {
  const [st, setSt] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    window.electronAPI.updateStatus?.().then(setSt).catch(() => {})
    return window.electronAPI.onUpdateStatus?.(setSt)
  }, [])
  if (!st) return null
  if (st.state === 'downloading') {
    return <span className="update-pill" title={`downloading tri-agent ${st.version ?? ''}`}>updating {st.percent ?? 0}%</span>
  }
  if (st.state === 'ready' || st.state === 'available') {
    return (
      <button
        className="update-pill ready"
        onClick={() => window.electronAPI.updateApply()}
        title={st.state === 'ready' ? `restart to install tri-agent ${st.version}` : `download tri-agent ${st.version}`}
      >
        {st.state === 'ready' ? `restart to update · v${st.version}` : `v${st.version} available`}
      </button>
    )
  }
  return null
}
