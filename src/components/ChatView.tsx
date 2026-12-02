import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { applyEvent, mergeUsage, type ChatItem, type Conversation, type ModelOption, type PermissionModeOption, type UsageInfo } from '../../shared/chat'
import { renderMarkdown } from '../lib/markdown'
import ToolCard from './ToolCard'
import ModelPicker from './ModelPicker'
import UsageMeter from './UsageMeter'
import ModePicker, { nextMode } from './ModePicker'

const AGENT_ICON: Record<string, string> = { claude: '◈', opencode: '◉', pi: '◎' }

interface ChatViewProps {
  conversation: Conversation
  initialBusy?: boolean
  /** Set when the agent couldn't start; the transcript is still shown. */
  startError?: string | null
}

export default function ChatView({ conversation, initialBusy, startError }: ChatViewProps) {
  const { meta } = conversation
  const [items, setItems] = useState<ChatItem[]>(conversation.items)
  const [busy, setBusy] = useState(!!initialBusy)
  const [exited, setExited] = useState(false)
  const [draft, setDraft] = useState('')
  const [title, setTitle] = useState(meta.title)
  const [models, setModels] = useState<ModelOption[]>([])
  const [model, setModel] = useState(meta.model)
  const [effort, setEffort] = useState(meta.effort)
  const [usage, setUsage] = useState<UsageInfo>({})
  const [modes, setModes] = useState<PermissionModeOption[]>([])
  const [mode, setMode] = useState(meta.permissionMode)
  const [account, setAccount] = useState<{ label: string | null; detail?: string }>({ label: null })
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const unsub = window.electronAPI.onChatEvent(({ conversationId, event }) => {
      if (conversationId !== meta.id) return
      if (event.type === 'models') {
        setModels(event.models)
        if (event.current && !event.models.some((m) => m.id === 'default')) setModel((m) => (m === 'default' ? event.current! : m))
        if (event.effort) setEffort((e) => e ?? event.effort)
      }
      else if (event.type === 'model') {
        if (event.model) setModel(event.model)
        if (event.effort) setEffort(event.effort)
      }
      else if (event.type === 'usage') setUsage((u) => mergeUsage(u, event.usage))
      else if (event.type === 'modes') { setModes(event.modes); setMode(event.current) }
      else if (event.type === 'mode') setMode(event.mode)
      else if (event.type === 'account') setAccount({ label: event.label, detail: event.detail })
      else if (event.type === 'title') setTitle(event.title)
      else if (event.type === 'busy') setBusy(event.busy)
      else if (event.type === 'exit') setExited(true)
      else if (event.type === 'user') { setExited(false); setItems((prev) => applyEvent(prev, event)) }
      else setItems((prev) => applyEvent(prev, event))
    })
    // Anything that arrived before this view subscribed (model list, usage...).
    void window.electronAPI.chatState().then((st) => {
      if (!st) return
      if (st.models.length) setModels(st.models)
      setModel(st.model)
      if (st.effort) setEffort(st.effort)
      setUsage((u) => mergeUsage(st.usage, u))
      if (st.modes.length) setModes(st.modes)
      if (st.mode) setMode(st.mode)
      if (st.account?.label) setAccount(st.account)
      setTitle(st.title)
    })
    return unsub
  }, [meta.id])

  useEffect(() => { inputRef.current?.focus() }, [meta.id])

  // Follow new output unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && stickRef.current) el.scrollTop = el.scrollHeight
  }, [items, busy])

  const onScroll = () => {
    const el = scrollRef.current
    if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
  }

  const send = useCallback(() => {
    const text = draft.trim()
    if (!text || busy) return
    stickRef.current = true
    setDraft('')
    void window.electronAPI.chatSend(text)
  }, [draft, busy])

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    } else if (e.key === 'Escape' && busy) {
      void window.electronAPI.chatInterrupt()
    } else if (e.key === 'Tab' && e.shiftKey) {
      // Shift+Tab cycles the safe permission modes, as in Claude Code.
      const next = nextMode(modes, mode)
      if (next) {
        e.preventDefault()
        void window.electronAPI.chatSetMode(next)
      }
    }
  }

  // Grow the input with its content, up to a cap.
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 220) + 'px'
  }, [draft])

  // Copy buttons inside rendered markdown code blocks.
  const onTranscriptClick = (e: React.MouseEvent) => {
    const btn = (e.target as HTMLElement).closest('.code-copy') as HTMLButtonElement | null
    if (!btn) return
    const code = btn.closest('.code-block')?.querySelector('code')?.textContent ?? ''
    void navigator.clipboard.writeText(code).then(() => {
      btn.textContent = 'copied'
      setTimeout(() => { btn.textContent = 'copy' }, 1200)
    })
  }

  const signIn = () => void window.electronAPI.chatLogin()

  const last = items[items.length - 1]
  const showTyping = busy && (!last || last.kind === 'user' || (last.kind === 'tool' && last.status !== 'running') || last.kind === 'permission' && !!last.resolved)
  const folderName = meta.folder.split(/[\\/]/).filter(Boolean).pop() ?? meta.folder

  return (
    <div className="chatview">
      <header className="chat-header">
        <div className="chat-header-main">
          <EditableTitle
            title={title}
            onRename={(t) => { setTitle(t); void window.electronAPI.historyRename(meta.id, t) }}
          />
          <span className="chat-sub">
            <span className="chat-agent">{AGENT_ICON[meta.agent]} {meta.agent}</span>
            <span className="chat-dot">·</span>
            <span title={meta.folder}>{folderName}</span>
          </span>
        </div>
        <div className="chat-header-actions">
          <UsageMeter usage={usage} agent={meta.agent} />
          <ModelPicker
            models={models}
            current={model}
            effort={effort}
            onModel={(id) => void window.electronAPI.chatSetModel(id)}
            onEffort={(lvl) => void window.electronAPI.chatSetEffort(lvl)}
          />
          {account.label ? (
            <button
              className="ghost-btn account-btn"
              onClick={signIn}
              title={`${account.detail ?? `Signed in as ${account.label}`}\nClick to sign in again or switch account`}
            >
              <span className="account-dot" />
              <span className="account-label">{account.label}</span>
            </button>
          ) : (
            <button className="ghost-btn" onClick={signIn} title={`Open a window to sign in to ${meta.agent}`}>
              sign in
            </button>
          )}
        </div>
      </header>

      <div className="transcript" ref={scrollRef} onScroll={onScroll} onClick={onTranscriptClick}>
        <div className="transcript-inner">
          {items.length === 0 && !startError && (
            <div className="chat-empty">
              <div className="chat-empty-icon">{AGENT_ICON[meta.agent]}</div>
              <div className="chat-empty-title">What should {meta.agent} work on?</div>
              <div className="chat-empty-sub">in {meta.folder}</div>
            </div>
          )}
          {startError && (
            <div className="notice error">
              <div className="notice-text">couldn't start {meta.agent}: {startError}</div>
            </div>
          )}
          {items.map((it) => <Item key={it.id} item={it} onSignIn={signIn} />)}
          {showTyping && <div className="typing"><span /><span /><span /></div>}
          {exited && !busy && (
            <div className="exit-line">{meta.agent} stopped · send a message to start it again</div>
          )}
        </div>
      </div>

      <div className="composer">
        <div className="composer-box">
          <textarea
            ref={inputRef}
            value={draft}
            rows={1}
            placeholder={busy ? `${meta.agent} is working… (esc to stop)` : `Message ${meta.agent}`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            spellCheck
          />
          {busy ? (
            <button className="composer-btn stop" onClick={() => window.electronAPI.chatInterrupt()} title="Stop (Esc)">
              <span className="stop-square" />
            </button>
          ) : (
            <button className="composer-btn" onClick={send} disabled={!draft.trim()} title="Send (Enter)">
              ↑
            </button>
          )}
        </div>
        <div className="composer-foot">
          <ModePicker modes={modes} current={mode} onChange={(id) => void window.electronAPI.chatSetMode(id)} />
          <div className="composer-hint">enter to send · shift+enter for a new line{nextMode(modes, mode) ? ' · shift+tab to switch mode' : ''}</div>
        </div>
      </div>
    </div>
  )
}

/** Click the title to rename the chat; Enter saves, Esc cancels. */
function EditableTitle({ title, onRename }: { title: string; onRename: (t: string) => void }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(title)
  const cancelled = useRef(false)
  useEffect(() => { if (!editing) setValue(title) }, [title, editing])
  const save = () => {
    const t = value.trim()
    setEditing(false)
    if (!cancelled.current && t && t !== title) onRename(t)
  }
  return editing ? (
    <input
      className="title-input"
      value={value}
      autoFocus
      maxLength={120}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') save()
        else if (e.key === 'Escape') { cancelled.current = true; setEditing(false) }
      }}
    />
  ) : (
    <button className="chat-title" onClick={() => { cancelled.current = false; setEditing(true) }} title="Rename chat">
      {title}
      <span className="chat-title-edit">✎</span>
    </button>
  )
}

const Item = memo(function Item({ item, onSignIn }: { item: ChatItem; onSignIn: () => void }) {
  switch (item.kind) {
    case 'user':
      return <div className="msg-user"><div className="bubble">{item.text}</div></div>
    case 'assistant':
      return <Markdown text={item.text} />
    case 'thinking':
      return <Thinking text={item.text} />
    case 'tool':
      return <ToolCard item={item} />
    case 'permission':
      return <PermissionCard item={item} />
    case 'plan':
      return (
        <div className="plan">
          <div className="plan-head">plan</div>
          {item.entries.map((e, i) => (
            <div key={i} className={`plan-entry ${e.status}`}>
              <span className="plan-box">{e.status === 'completed' ? '✓' : e.status === 'in_progress' ? '•' : ''}</span>
              <span>{e.content}</span>
            </div>
          ))}
        </div>
      )
    case 'notice':
      return (
        <div className={`notice ${item.level}`}>
          <div className="notice-text">{item.text}</div>
          {item.auth && (
            <button className="notice-btn" onClick={onSignIn}>sign in</button>
          )}
        </div>
      )
  }
})

const Markdown = memo(function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text])
  return <div className="msg-assistant markdown" dangerouslySetInnerHTML={{ __html: html }} />
})

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const preview = text.trim().split('\n').filter(Boolean).pop() ?? ''
  return (
    <div className={`thinking ${open ? 'open' : ''}`}>
      <button className="thinking-head" onClick={() => setOpen((o) => !o)}>
        <span className="caret">{open ? '▾' : '▸'}</span> thinking
        {!open && <span className="thinking-preview">{preview}</span>}
      </button>
      {open && <div className="thinking-body">{text}</div>}
    </div>
  )
}

function PermissionCard({ item }: { item: Extract<ChatItem, { kind: 'permission' }> }) {
  const [sent, setSent] = useState(false)
  const answer = (id: string) => {
    setSent(true)
    void window.electronAPI.chatAnswer(item.requestId, id)
  }
  return (
    <div className={`permission ${item.resolved ? 'resolved' : ''}`}>
      <div className="permission-title">{item.title}</div>
      {item.detail && (item.markdown
        ? <div className="permission-plan"><Markdown text={item.detail} /></div>
        : <pre className="permission-detail">{item.detail}</pre>)}
      {item.resolved ? (
        <div className="permission-result">{item.resolved}</div>
      ) : (
        <div className="permission-actions">
          {item.options.map((o) => (
            <button key={o.id} className={`perm-btn ${o.kind}`} disabled={sent} onClick={() => answer(o.id)}>
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
