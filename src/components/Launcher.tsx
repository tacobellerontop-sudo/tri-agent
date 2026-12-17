import { useState, useEffect, useRef, useCallback } from 'react'
import type { AgentConfig } from '../App'
import { NO_ONLINE_REASON, hasOnline } from '../../shared/online'
import { TOOL_IDS, type DepStatus, type DepsReport, type Source, type ToolId, type ToolStatus } from '../../shared/deps'
import { BUILTIN_PROMPTS } from '../../shared/prompts'
import { PROVIDERS, parseModelList, providerDef, type EndpointInfo, type KeysView } from '../../shared/providers'

type AgentId = 'claude' | 'opencode' | 'pi'
type Environment = 'local' | 'online'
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
  // Where the agent runs: this PC (in a folder) or its provider's cloud
  const [env,      setEnv]      = useState<Environment>('local')
  const [onlineOpened, setOnlineOpened] = useState(false)
  const [busy,     setBusy]     = useState(false)
  const [launchError, setLaunchError] = useState<string | null>(null)
  const [promptPreset, setPromptPreset] = useState('default')
  const [systemPrompt, setSystemPrompt] = useState('')
  const [showPrompt, setShowPrompt] = useState(false)

  // Where each agent (and Node.js) comes from: this PC, or tri-agent's own copy
  const [deps,      setDeps]      = useState<DepsReport | null>(null)
  const [failed,    setFailed]    = useState<Partial<Record<AgentId, boolean>>>({})
  const [showLog,   setShowLog]   = useState(false)
  const [logLines,  setLogLines]  = useState<string[]>([])
  const [installing, setInstalling] = useState<AgentId | null>(null)
  const [installingTool, setInstallingTool] = useState<ToolId | null>(null)
  const [showTools, setShowTools] = useState(false)
  const logRef = useRef<HTMLDivElement>(null)
  const unsubRef = useRef<(() => void) | null>(null)

  const [depsError, setDepsError] = useState<string | null>(null)
  const refreshDeps = useCallback(async () => {
    try {
      const r = await window.electronAPI.depsReport()
      setDeps(r)
      setDepsError(null)
      return r
    } catch (err) {
      setDepsError(err instanceof Error ? err.message : String(err))
      throw err
    }
  }, [])

  // Look for installed agents on mount
  useEffect(() => { refreshDeps().catch(() => {}) }, [refreshDeps])

  const statusOf = (id: AgentId): InstallStatus => {
    if (installing === id) return 'installing'
    if (!deps) return 'checking'
    if (deps.agents[id].active) return 'installed'
    return failed[id] ? 'error' : 'missing'
  }
  const status = {
    claude: statusOf('claude'), opencode: statusOf('opencode'), pi: statusOf('pi'),
  } as Record<AgentId, InstallStatus>

  const anyInstalling = installing !== null || installingTool !== null
  const hideMain = showLog || showTools

  const setSource = async (target: AgentId | ToolId, source: Source) => {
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
    setOnlineOpened(false)
    if (!hasOnline(id)) setEnv('local')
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

  const startToolInstall = async (id: ToolId) => {
    const name = deps?.tools[id].name ?? id
    setInstallingTool(id)
    setShowLog(true)
    setLogLines([`installing a private copy of ${name} for tri-agent...\n`])
    const unsubData = window.electronAPI.onInstallData((chunk) => setLogLines((l) => [...l, chunk]))
    unsubRef.current = unsubData
    const result = await window.electronAPI.installTool(id)
    unsubData()
    unsubRef.current = null

    let report = await refreshDeps()
    if (result.success && report.tools[id].app) {
      if (report.tools[id].active !== 'app') report = await window.electronAPI.depsSetSource(id, 'app')
      setDeps(report)
      setLogLines((l) => [...l, `\n✓ ${name} installed in tri-agent's folder\n`])
    } else {
      setLogLines((l) => [...l, `\n✗ install failed: ${result.error ?? `${name} can't be found after installing`}\n`])
    }
    setInstallingTool(null)
  }

  const dismissLog = () => {
    setShowLog(false)
    setLogLines([])
  }

  const launch = async () => {
    if (online) return launchOnline()
    if (!folder || busy) return
    setBusy(true)
    setLaunchError(null)
    const err = await onLaunch({
      agent: agentId,
      model,
      folder,
      promptPreset: promptPreset !== 'default' ? promptPreset : undefined,
      systemPrompt: systemPrompt.trim() || undefined,
    })
    if (err) {
      setLaunchError(err)
      setBusy(false)
    }
  }

  const launchOnline = async () => {
    setLaunchError(null)
    const res = await window.electronAPI.openOnline(agentId)
    if (res.ok) setOnlineOpened(true)
    else setLaunchError(res.error ?? 'could not open the online environment')
  }

  const selectedAgent = AGENTS.find((a) => a.id === agentId)!
  const selectedStatus = status[agentId]
  const selectedDeps = deps?.agents[agentId]
  const online = env === 'online' && hasOnline(agentId)
  // Online needs nothing installed on this PC.
  const canLaunch = online ? !busy : !!folder && !busy && selectedStatus === 'installed'
  const showLocal = !hideMain && !online

  return (
    <div className="launcher">
      <div className="launcher-header">
        <div className="launcher-header-row">
          <h1 className="launcher-title">tri-agent</h1>
          <button
            className={`tools-btn ${showTools ? 'on' : ''}`}
            onClick={() => { setShowTools((v) => !v); setShowLog(false) }}
            disabled={anyInstalling}
            title="Node.js/npm, Git, Python, Rust"
          >
            tools
          </button>
        </div>
        <p className="launcher-subtitle">pick an agent and start building</p>
      </div>

      {depsError && !showLog && (
        <div className="install-banner launch-error" role="alert">
          <span className="install-banner-text">couldn't check what's installed: {depsError}</span>
          <button className="install-banner-btn cancel" onClick={() => refreshDeps().catch(() => {})}>retry</button>
        </div>
      )}

      {/* Agent grid */}
      {!showTools && <div className="launcher-section">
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
      </div>}

      {/* Where the agent runs: this PC or online */}
      {!hideMain && (
        <div className="launcher-section">
          <span className="launcher-label">runs on</span>
          <div className="source-toggle" role="radiogroup" aria-label="runs on">
            <button
              role="radio"
              aria-checked={!online}
              className={!online ? 'on' : ''}
              onClick={() => { setEnv('local'); setLaunchError(null) }}
            >
              this pc
            </button>
            <button
              role="radio"
              aria-checked={online}
              className={online ? 'on' : ''}
              onClick={() => { setEnv('online'); setLaunchError(null); setOnlineOpened(false) }}
              disabled={!hasOnline(agentId)}
              title={NO_ONLINE_REASON[agentId] ?? "runs in Claude's cloud (claude.ai/code)"}
            >
              online{hasOnline(agentId) ? '' : ' · claude only'}
            </button>
          </div>
          {online && (
            <div className="online-note">
              Runs in Claude's cloud on claude.ai/code, in its own window. Sign in with a claude.ai
              Pro, Max, Team or Enterprise account, then pick a GitHub repository there instead of
              a folder. Nothing is installed on this PC, and it keeps running if you close tri-agent.
            </div>
          )}
          {!online && !hasOnline(agentId) && NO_ONLINE_REASON[agentId] && (
            <div className="source-meta"><span className="source-path">{NO_ONLINE_REASON[agentId]}</span></div>
          )}
        </div>
      )}

      {/* Where the selected agent comes from */}
      {showLocal && selectedDeps && (
        <SourcePicker
          label="source"
          dep={selectedDeps}
          systemName="this pc"
          appName="tri-agent copy"
          onPick={(src) => setSource(agentId, src)}
          disabled={anyInstalling}
        />
      )}

      {/* Install banner — shown when the copy the user picked isn't there */}
      {!online && (selectedStatus === 'missing' || selectedStatus === 'error') && selectedDeps && (
        selectedDeps.preferred === 'system' ? (
          <div className="install-banner">
            <span className="install-banner-text">{agentId} wasn't found on this PC</span>
            <button className="install-banner-btn" onClick={() => setSource(agentId, 'app')} disabled={anyInstalling}>
              use tri-agent copy
            </button>
          </div>
        ) : (
          <div className="install-banner">
            <span className="install-banner-text">
              {selectedStatus === 'error'
                ? 'install failed'
                : `install ${agentId} into tri-agent's own folder${
                    deps && !deps.tools.node.active ? ', with Node.js + npm' : ''
                  } (removed when you uninstall tri-agent)`}
            </span>
            <button
              className="install-banner-btn"
              onClick={() => startInstall(agentId)}
              disabled={anyInstalling}
            >
              install
            </button>
          </div>
        )
      )}

      {/* The copy in use is an old package the agent no longer ships as */}
      {!online && selectedStatus === 'installed' && selectedDeps?.outdated && (
        <div className="install-banner">
          <span className="install-banner-text">{selectedDeps.outdated}</span>
          <button className="install-banner-btn" onClick={() => startInstall(agentId)} disabled={anyInstalling}>
            update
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
              setInstalling(null)
              setShowLog(false)
              refreshDeps().catch(() => {})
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
            {anyInstalling ? (
              <button className="install-log-close" onClick={() => window.electronAPI.cancelInstall()}>cancel</button>
            ) : (
              <button className="install-log-close" onClick={dismissLog}>dismiss</button>
            )}
          </div>
          <div className="install-log" ref={logRef}>
            {logLines.join('')}
          </div>
        </div>
      )}

      {/* Model select — only when installed */}
      {showLocal && selectedStatus === 'installed' && (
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

      {/* Instruction template / preset + custom system prompt */}
      {showLocal && selectedStatus === 'installed' && (
        <div className="launcher-section">
          <div className="launcher-label-row">
            <span className="launcher-label">instructions</span>
            <button
              className={`runtime-link prompt-toggle ${showPrompt ? 'on' : ''}`}
              onClick={() => setShowPrompt((v) => !v)}
              type="button"
            >
              {showPrompt ? 'hide' : systemPrompt.trim() ? 'edit' : 'add custom'}
            </button>
          </div>
          <div className="model-select">
            <select value={promptPreset} onChange={(e) => setPromptPreset(e.target.value)}>
              {BUILTIN_PROMPTS.map((p) => (
                <option key={p.id} value={p.id}>{p.label} — {p.description}</option>
              ))}
            </select>
          </div>
          {showPrompt && (
            <textarea
              className="prompt-textarea"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="Optional extra instructions for this session (e.g. tone, project rules, or a role). Added on top of the preset."
              rows={4}
              spellCheck
            />
          )}
          {!showPrompt && systemPrompt.trim() && (
            <div className="source-meta"><span className="source-path">Custom instructions will be added to this session.</span></div>
          )}
        </div>
      )}

      {/* Folder picker — only when installed */}
      {showLocal && selectedStatus === 'installed' && (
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

      {!hideMain && launchError && (
        <div className="install-banner launch-error" role="alert">
          <span className="install-banner-text">couldn't start {agentId}: {launchError}</span>
        </div>
      )}

      {!hideMain && online && onlineOpened && !launchError && (
        <div className="online-note opened">opened claude online in a new window</div>
      )}

      {/* Developer tools the agents get (Node.js, Git, Python, Rust) */}
      {showLocal && deps && <ToolsLine deps={deps} onOpen={() => setShowTools(true)} />}

      {showTools && !showLog && !deps && <div className="tools-intro">checking what's installed...</div>}

      {showTools && !showLog && deps && (
        <ToolsPanel
          deps={deps}
          disabled={anyInstalling}
          onPick={(id, src) => setSource(id, src)}
          onInstall={startToolInstall}
          onClose={() => setShowTools(false)}
        />
      )}

      {/* Launch button */}
      {!hideMain && (
        <div className="launch-area">
          <button
            className="launch-btn"
            disabled={!canLaunch}
            onClick={launch}
          >
            {online
              ? 'open online →'
              : busy ? 'launching...' : selectedStatus === 'checking' ? 'checking...' : 'launch →'}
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
function SourcePicker({ label, dep, systemName, appName, onPick, disabled, showVersion }: {
  showVersion?: boolean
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
      {shown && (
        <div className="source-meta">
          {showVersion && shown.version && <span className="source-version">{shown.version}</span>}
          <span className="source-path" title={shown.path}>{shown.path}</span>
        </div>
      )}
    </div>
  )
}

/** One-line summary of the developer tools, with a link to manage them. */
function ToolsLine({ deps, onOpen }: { deps: DepsReport; onOpen: () => void }) {
  return (
    <div className="runtime-line">
      {TOOL_IDS.map((id) => {
        const t = deps.tools[id]
        const active = t.active ? t[t.active] : null
        return (
          <span key={id} title={active ? `${active.path}${t.active === 'app' ? " (tri-agent's copy)" : ''}` : 'not found'}>
            {id} {active ? (t.active === 'app' ? '✓ own' : '✓') : '–'}
          </span>
        )
      })}
      <span className="runtime-sep">·</span>
      <button className="runtime-link" onClick={onOpen}>manage tools</button>
    </div>
  )
}

/** Each developer tool: this PC's copy or tri-agent's own, with install buttons. */
function ToolsPanel({ deps, disabled, onPick, onInstall, onClose }: {
  deps: DepsReport
  disabled: boolean
  onPick: (id: ToolId, s: Source) => void
  onInstall: (id: ToolId) => void
  onClose: () => void
}) {
  return (
    <div className="tools-panel">
      <div className="tools-head">
        <span className="launcher-label">tools</span>
        <button className="runtime-link" onClick={onClose}>done</button>
      </div>
      <p className="tools-intro">
        Agents get these on their PATH. tri-agent uses what's on this PC, or installs its own
        copy into its folder, which is deleted when you uninstall tri-agent.
      </p>
      {TOOL_IDS.map((id) => {
        const t: ToolStatus = deps.tools[id]
        const selected = t.preferred === 'auto' ? t.active : t.preferred
        const needsInstall = t.installable && !t.app && (selected === 'app' || !t.system)
        return (
          <div key={id} className="tool-row">
            <SourcePicker
              label={t.name}
              dep={t}
              systemName="this pc"
              appName="tri-agent copy"
              onPick={(src) => onPick(id, src)}
              disabled={disabled}
              showVersion
            />
            {!t.installable && !t.system && (
              <div className="tool-note">not found; install it on this PC to use it</div>
            )}
            {t.note && <div className="tool-note">{t.note}</div>}
            {needsInstall && (
              <button className="install-banner-btn tool-install" onClick={() => onInstall(id)} disabled={disabled}>
                install tri-agent copy
              </button>
            )}
          </div>
        )
      })}
      <GitSignIn />
      <ApiKeys />
      <button className="runtime-link" onClick={() => window.electronAPI.depsOpenFolder()} title={deps.depsDir}>
        open tri-agent's folder
      </button>
    </div>
  )
}

/**
 * GitHub sign-in for the agents' git and gh. The token stays encrypted in
 * tri-agent's data and is handed only to agent processes; your own git
 * config and Windows Credential Manager aren't touched.
 */
function GitSignIn() {
  const [account, setAccount] = useState<GitIdentity | null | undefined>(undefined)
  const [editing, setEditing] = useState(false)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { window.electronAPI.gitAccount().then(setAccount) }, [])

  const save = async () => {
    setBusy(true)
    setError(null)
    const res = await window.electronAPI.gitSignIn(token)
    setBusy(false)
    if (res.ok) {
      setAccount(res.account ?? null)
      setEditing(false)
      setToken('')
    } else {
      setError(res.error ?? 'sign-in failed')
    }
  }

  const signOut = async () => {
    await window.electronAPI.gitSignOut()
    setAccount(null)
  }

  return (
    <div className="tool-row">
      <span className="launcher-label">git sign-in</span>
      {account === undefined ? (
        <div className="tools-intro">checking...</div>
      ) : account && !editing ? (
        <div className="git-account">
          <span>
            github <b>@{account.login}</b>
            <span className="git-ident">{account.name} &lt;{account.email}&gt;</span>
          </span>
          <button className="runtime-link" onClick={signOut}>sign out</button>
        </div>
      ) : editing ? (
        <div className="git-form">
          <p className="tools-intro">
            Paste a GitHub token.{' '}
            <button className="runtime-link" onClick={() => window.electronAPI.gitNewTokenPage()}>create one on github.com</button>
            {' '}(repo and workflow scopes are pre-selected). It's stored encrypted in tri-agent and only given to agents.
          </p>
          <div className="folder-picker">
            <input
              className="folder-path git-token"
              type="password"
              placeholder="ghp_... or github_pat_..."
              value={token}
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && token && !busy) void save() }}
              autoFocus
            />
            <button className="folder-btn" onClick={save} disabled={!token || busy}>{busy ? 'checking...' : 'sign in'}</button>
          </div>
          {error && <div className="tool-note">{error}</div>}
          <button className="runtime-link" onClick={() => { setEditing(false); setError(null) }}>cancel</button>
        </div>
      ) : (
        <div className="git-account">
          <span className="tools-intro">Agents use your PC's git sign-in, if any.</span>
          <button className="install-banner-btn" onClick={() => setEditing(true)}>sign in to GitHub</button>
        </div>
      )}
    </div>
  )
}

/**
 * API keys for model providers, and custom OpenAI-compatible endpoints.
 * Keys stay encrypted in tri-agent's data and are handed only to the agent
 * processes, through their environment, when a chat starts.
 */
function ApiKeys() {
  const [view, setView] = useState<KeysView | null>(null)
  const [adding, setAdding] = useState<'key' | 'endpoint' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // key form
  const [provider, setProvider] = useState(PROVIDERS[0].id)
  const [key, setKey] = useState('')
  const [forClaude, setForClaude] = useState(false)

  // endpoint form
  const [editId, setEditId] = useState<string | undefined>(undefined)
  const [epName, setEpName] = useState('')
  const [epUrl, setEpUrl] = useState('')
  const [epKey, setEpKey] = useState('')
  const [epModels, setEpModels] = useState('')

  useEffect(() => { window.electronAPI.keysView().then(setView) }, [])

  const run = async (fn: () => Promise<{ ok: boolean; error?: string; view: KeysView }>, after?: () => void) => {
    setBusy(true)
    setError(null)
    const res = await fn()
    setBusy(false)
    setView(res.view)
    if (res.ok) after?.()
    else setError(res.error ?? 'that failed')
  }

  const close = () => {
    setAdding(null)
    setError(null)
    setKey('')
    setEpKey('')
  }

  const editEndpoint = (e?: EndpointInfo) => {
    setEditId(e?.id)
    setEpName(e?.name ?? '')
    setEpUrl(e?.baseUrl ?? '')
    setEpKey('')
    setEpModels(e?.models.join(', ') ?? '')
    setError(null)
    setAdding('endpoint')
  }

  const fetchModels = async () => {
    setBusy(true)
    setError(null)
    const res = await window.electronAPI.keysFetchModels(epUrl, epKey || undefined, editId)
    setBusy(false)
    if (res.ok && res.models) setEpModels(res.models.join(', '))
    else setError(res.error ?? "couldn't list the models")
  }

  const def = providerDef(provider)
  const saved = new Set(view?.keys.map((k) => k.provider))

  return (
    <div className="tool-row">
      <span className="launcher-label">api keys</span>
      {!view ? (
        <div className="tools-intro">checking...</div>
      ) : (
        <>
          <p className="tools-intro">
            Keys for opencode and pi, so you don't need their sign-in. They're stored encrypted in tri-agent
            and only given to the agents. New chats pick up changes.
          </p>
          {view.keys.map((k) => (
            <div key={k.provider} className="git-account">
              <span>
                <b>{providerDef(k.provider)?.name ?? k.provider}</b> <span className="key-hint">····{k.hint}</span>
                {k.provider === 'anthropic' && (
                  <label className="key-claude">
                    <input
                      type="checkbox"
                      checked={!!k.useForClaude}
                      disabled={busy}
                      onChange={(e) => run(() => window.electronAPI.keysSetClaude(e.target.checked))}
                    />
                    use for claude too (bills the API, not your subscription)
                  </label>
                )}
              </span>
              <button className="runtime-link" disabled={busy} onClick={() => run(() => window.electronAPI.keysRemove(k.provider))}>remove</button>
            </div>
          ))}
          {view.endpoints.map((e) => (
            <div key={e.id} className="git-account">
              <span>
                <b>{e.name}</b> <span className="key-hint">{e.hasKey ? `····${e.hint}` : 'no key'}</span>
                <span className="git-ident">{e.baseUrl} · {e.models.length} model{e.models.length === 1 ? '' : 's'} as {e.id}/…</span>
              </span>
              <span className="key-actions">
                <button className="runtime-link" disabled={busy} onClick={() => editEndpoint(e)}>edit</button>
                <button className="runtime-link" disabled={busy} onClick={() => run(() => window.electronAPI.keysRemoveEndpoint(e.id))}>remove</button>
              </span>
            </div>
          ))}

          {adding === 'key' && (
            <div className="git-form">
              <div className="model-select key-provider">
                <select value={provider} onChange={(e) => setProvider(e.target.value)}>
                  {PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}{saved.has(p.id) ? ' (replace saved key)' : ''}</option>
                  ))}
                </select>
              </div>
              <div className="folder-picker">
                <input
                  className="folder-path git-token"
                  type="password"
                  placeholder={def?.placeholder ?? 'API key'}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && key && !busy) void run(() => window.electronAPI.keysSave(provider, key, forClaude), close) }}
                  autoFocus
                />
                <button className="folder-btn" disabled={!key || busy} onClick={() => run(() => window.electronAPI.keysSave(provider, key, forClaude), close)}>save</button>
              </div>
              {provider === 'anthropic' && (
                <label className="key-claude">
                  <input type="checkbox" checked={forClaude} onChange={(e) => setForClaude(e.target.checked)} />
                  use for claude too (bills the API, not your subscription)
                </label>
              )}
              <span className="tools-intro">
                <button className="runtime-link" onClick={() => window.electronAPI.keysOpenPage(provider)}>get a {def?.name} key</button>
                {' · '}
                <button className="runtime-link" onClick={close}>cancel</button>
              </span>
            </div>
          )}

          {adding === 'endpoint' && (
            <div className="git-form">
              <p className="tools-intro">
                Any OpenAI-compatible API: a gateway, LM Studio (http://localhost:1234/v1), Ollama
                (http://localhost:11434/v1), vLLM... It shows up in opencode's and pi's model list.
              </p>
              <input className="folder-path git-token key-field" placeholder="name, e.g. LM Studio" value={epName} onChange={(e) => setEpName(e.target.value)} autoFocus />
              <input className="folder-path git-token key-field" placeholder="base URL, e.g. https://api.example.com/v1" value={epUrl} onChange={(e) => setEpUrl(e.target.value)} />
              <input
                className="folder-path git-token key-field"
                type="password"
                placeholder={editId && view.endpoints.find((x) => x.id === editId)?.hasKey ? 'key (leave empty to keep the saved one)' : 'API key (optional for local servers)'}
                value={epKey}
                onChange={(e) => setEpKey(e.target.value)}
              />
              <div className="folder-picker">
                <input className="folder-path git-token" placeholder="model ids, comma separated" value={epModels} onChange={(e) => setEpModels(e.target.value)} />
                <button className="folder-btn" disabled={!epUrl || busy} onClick={fetchModels}>fetch models</button>
              </div>
              <span className="tools-intro">
                <button
                  className="install-banner-btn"
                  disabled={!epName || !epUrl || busy}
                  onClick={() => run(() => window.electronAPI.keysSaveEndpoint({
                    id: editId, name: epName, baseUrl: epUrl, key: epKey || undefined, models: parseModelList(epModels),
                  }), close)}
                >
                  {busy ? 'saving...' : 'save endpoint'}
                </button>
                {' '}
                <button className="runtime-link" onClick={close}>cancel</button>
              </span>
            </div>
          )}

          {error && <div className="tool-note">{error}</div>}
          {!view.canSave && <div className="tool-note">Windows can't encrypt keys here, so they can't be saved.</div>}

          {!adding && view.canSave && (
            <div className="key-actions">
              <button className="install-banner-btn" onClick={() => { setError(null); setAdding('key') }}>add an api key</button>
              <button className="install-banner-btn" onClick={() => editEndpoint()}>add a custom endpoint</button>
            </div>
          )}
        </>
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
