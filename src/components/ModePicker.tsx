import { useEffect, useRef, useState } from 'react'
import type { PermissionModeOption } from '../../shared/chat'

interface ModePickerProps {
  modes: PermissionModeOption[]
  current?: string
  onChange: (id: string) => void
}

const ICON: Record<string, string> = {
  default: '◇', ask: '◇', acceptEdits: '✎', auto: '◈', plan: '☰', dontAsk: '⊘', bypassPermissions: '⚠', full: '⚠',
}

/** The next safe mode for Shift+Tab; risky modes are only picked from the menu. */
export function nextMode(modes: PermissionModeOption[], current?: string): string | null {
  const cycle = modes.filter((m) => !m.danger)
  if (cycle.length < 2) return null
  const i = cycle.findIndex((m) => m.id === current)
  return cycle[(i + 1) % cycle.length].id
}

export default function ModePicker({ modes, current, onChange }: ModePickerProps) {
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) { setConfirm(null); return }
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (modes.length === 0) return null
  const cur = modes.find((m) => m.id === current) ?? modes[0]
  const single = modes.length === 1

  const pick = (m: PermissionModeOption) => {
    if (m.danger && confirm !== m.id) { setConfirm(m.id); return }
    if (m.id !== current) onChange(m.id)
    setOpen(false)
  }

  return (
    <div className="mode-picker" ref={rootRef}>
      <button
        className={`mode-btn ${cur.danger ? 'danger' : ''} mode-${cur.id}`}
        onClick={() => !single && setOpen((o) => !o)}
        title={single ? cur.description : `${cur.description}\nShift+Tab in the message box to switch`}
        disabled={single}
      >
        <span className="mode-icon">{ICON[cur.id] ?? '◇'}</span>
        {cur.label}
        {!single && <span className="model-btn-caret">▴</span>}
      </button>

      {open && (
        <div className="mode-pop">
          <div className="mode-head">permissions</div>
          {modes.map((m) => (
            <button
              key={m.id}
              className={`mode-row ${m.id === cur.id ? 'current' : ''} ${m.danger ? 'danger' : ''}`}
              onClick={() => pick(m)}
            >
              <span className="mode-icon">{ICON[m.id] ?? '◇'}</span>
              <span className="mode-row-main">
                <span className="mode-row-label">{m.label}</span>
                <span className="mode-row-desc">
                  {confirm === m.id ? 'Click again to confirm. The agent will run anything without asking.' : m.description}
                </span>
              </span>
              <span className="model-row-check">{m.id === cur.id ? '✓' : ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
