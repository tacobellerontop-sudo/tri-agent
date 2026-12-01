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
