import { useEffect, useMemo, useRef, useState } from 'react'
import type { ModelOption } from '../../shared/chat'

interface ModelPickerProps {
  models: ModelOption[]
  current: string
  effort?: string
  onModel: (id: string) => void
  onEffort: (level: string) => void
}

const fmtContext = (n?: number) =>
  !n ? '' : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M ctx` : `${Math.round(n / 1000)}k ctx`

/**
 * The model list comes from the agent itself, so it shows exactly what that
 * agent can use with its current sign-in. Switching applies from the next
 * message without restarting the chat.
 */
export default function ModelPicker({ models, current, effort, onModel, onEffort }: ModelPickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const currentModel = models.find((m) => m.id === current)
  const label = currentModel?.label ?? current

  const q = query.trim().toLowerCase()
  const filtered = useMemo(
    () => (q ? models.filter((m) => `${m.label} ${m.id} ${m.group ?? ''} ${m.description ?? ''}`.toLowerCase().includes(q)) : models),
    [models, q],
  )

  // Ctrl+M opens the picker from anywhere in the chat.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'm') {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(Math.max(0, models.findIndex((m) => m.id === current)))
    requestAnimationFrame(() => searchRef.current?.focus())
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setActive(0) }, [q])

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  const pick = (id: string) => {
    if (id !== current) onModel(id)
    setOpen(false)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, filtered.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); const m = filtered[active]; if (m) pick(m.id) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false) }
  }

  const efforts = currentModel?.efforts ?? []

  // Rows with group headings, keeping a flat index for keyboard navigation.
  const rows: ({ kind: 'group'; name: string } | { kind: 'model'; m: ModelOption; index: number })[] = []
  let lastGroup: string | undefined
  filtered.forEach((m, index) => {
    if (m.group && m.group !== lastGroup) rows.push({ kind: 'group', name: m.group })
    lastGroup = m.group
    rows.push({ kind: 'model', m, index })
  })

  return (
    <div className="model-picker" ref={rootRef}>
      <button
        className={`model-btn ${open ? 'open' : ''}`}
        onClick={() => setOpen((o) => !o)}
        disabled={models.length === 0}
        title={models.length ? 'Change model (Ctrl+M)' : 'Waiting for the agent to list its models'}
      >
        <span className="model-btn-label">{label}</span>
        {effort && efforts.length > 0 && <span className="model-btn-effort">{effort}</span>}
        <span className="model-btn-caret">▾</span>
      </button>

      {open && (
        <div className="model-pop" onKeyDown={onKeyDown}>
          <input
            ref={searchRef}
            className="model-search"
            placeholder={`search ${models.length} models`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="model-list" ref={listRef}>
            {filtered.length === 0 && <div className="model-empty">No model matches “{query}”.</div>}
            {rows.map((r, i) =>
              r.kind === 'group' ? (
                <div key={`g-${r.name}-${i}`} className="model-group">{r.name}</div>
              ) : (
                <button
                  key={r.m.id}
                  data-index={r.index}
                  className={`model-row ${r.m.id === current ? 'current' : ''} ${r.index === active ? 'active' : ''}`}
                  onMouseEnter={() => setActive(r.index)}
                  onClick={() => pick(r.m.id)}
                >
                  <span className="model-row-main">
                    <span className="model-row-label">{r.m.label}</span>
                    {(r.m.description || r.m.contextWindow) && (
                      <span className="model-row-desc">
                        {[r.m.description, fmtContext(r.m.contextWindow)].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </span>
                  <span className="model-row-id">{r.m.id !== r.m.label ? r.m.id : ''}</span>
                  <span className="model-row-check">{r.m.id === current ? '✓' : ''}</span>
                </button>
              ),
            )}
          </div>
          {efforts.length > 0 && (
            <div className="effort-bar">
              <span className="effort-label">effort</span>
              <div className="effort-seg">
                {efforts.map((lvl) => (
                  <button
                    key={lvl}
                    className={`effort-opt ${lvl === effort ? 'on' : ''}`}
                    onClick={() => onEffort(lvl)}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="model-foot">↑↓ to move · enter to pick · applies from your next message</div>
        </div>
      )}
    </div>
  )
}
