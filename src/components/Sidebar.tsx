import { useEffect, useState } from 'react'
import type { ConversationMeta } from '../../shared/chat'

const AGENT_ICON: Record<string, string> = { claude: '◈', opencode: '◉', pi: '◎' }

interface SidebarProps {
  activeId: string | null
  onSelect: (id: string) => void
  onNew: () => void
}

function groupLabel(ts: number): string {
  const d = new Date(ts)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const day = 86_400_000
  if (d >= today) return 'Today'
  if (d.getTime() >= today.getTime() - day) return 'Yesterday'
  if (d.getTime() >= today.getTime() - 7 * day) return 'Previous 7 days'
  if (d.getTime() >= today.getTime() - 30 * day) return 'Previous 30 days'
  return 'Older'
}

function timeLabel(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

export default function Sidebar({ activeId, onSelect, onNew }: SidebarProps) {
  const [chats, setChats] = useState<ConversationMeta[]>([])
  const [filter, setFilter] = useState('')

  useEffect(() => {
    const load = () => window.electronAPI.historyList().then(setChats)
    load()
    return window.electronAPI.onHistoryChanged(load)
  }, [])

  const q = filter.trim().toLowerCase()
  const shown = q
    ? chats.filter((c) => (c.title + ' ' + c.folder + ' ' + c.agent).toLowerCase().includes(q))
    : chats

  const groups: { label: string; items: ConversationMeta[] }[] = []
  for (const c of shown) {
    const label = groupLabel(c.updatedAt)
    const g = groups[groups.length - 1]
    if (g && g.label === label) g.items.push(c)
    else groups.push({ label, items: [c] })
  }

  const remove = (e: React.MouseEvent, id: string) => {
    e.stopPropagation()
    void window.electronAPI.historyDelete(id)
  }

  return (
    <aside className="sidebar">
      <button className="sidebar-new" onClick={onNew}>
        <span>+</span> new chat
      </button>
      {chats.length > 6 && (
        <input
          className="sidebar-search"
          placeholder="search chats"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      )}
      <div className="sidebar-list">
        {chats.length === 0 && <div className="sidebar-empty">Your chats will show up here.</div>}
        {groups.map((g) => (
          <div key={g.label} className="sidebar-group">
            <div className="sidebar-group-label">{g.label}</div>
            {g.items.map((c) => {
              const folder = c.folder.split(/[\\/]/).filter(Boolean).pop() ?? c.folder
              return (
                <div
                  key={c.id}
                  role="button"
                  tabIndex={0}
                  className={`sidebar-item ${c.id === activeId ? 'active' : ''}`}
                  onClick={() => onSelect(c.id)}
                  onKeyDown={(e) => { if (e.key === 'Enter') onSelect(c.id) }}
                  title={`${c.title}\n${c.agent} · ${c.folder}`}
                >
                  <span className="sidebar-item-icon">{AGENT_ICON[c.agent]}</span>
                  <span className="sidebar-item-text">
                    <span className="sidebar-item-title">{c.title}</span>
                    <span className="sidebar-item-sub">{folder} · {timeLabel(c.updatedAt)}</span>
                  </span>
                  <button className="sidebar-item-del" onClick={(e) => remove(e, c.id)} title="Delete chat">×</button>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </aside>
  )
}
