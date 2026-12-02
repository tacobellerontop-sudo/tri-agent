import { useEffect, useRef, useState } from 'react'
import type { UsageInfo } from '../../shared/chat'

const fmtTokens = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

function fmtReset(iso?: string | null): string {
  if (!iso) return ''
  const t = new Date(iso)
  if (isNaN(t.getTime())) return ''
  const mins = Math.round((t.getTime() - Date.now()) / 60000)
  if (mins <= 0) return 'resets now'
  if (mins < 60) return `resets in ${mins}m`
  if (mins < 24 * 60) return `resets in ${Math.floor(mins / 60)}h ${mins % 60}m`
  return `resets ${t.toLocaleDateString([], { weekday: 'short' })} ${t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
}

const level = (pct: number) => (pct >= 90 ? 'high' : pct >= 70 ? 'mid' : 'low')

function Bar({ pct }: { pct: number }) {
  const p = Math.max(0, Math.min(100, pct))
  return (
    <div className="usage-bar">
      <div className={`usage-bar-fill ${level(p)}`} style={{ width: `${p}%` }} />
    </div>
  )
}

/** Header pill with the tightest limit (or context fill); click for the full breakdown. */
export default function UsageMeter({ usage, agent }: { usage: UsageInfo; agent: string }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])

  const limits = (usage.limits ?? []).filter((l) => l.percent !== null) as { id: string; label: string; percent: number; resetsAt?: string | null }[]
  const ctxPct = usage.context && usage.context.max ? Math.round((usage.context.used / usage.context.max) * 100) : null
  const top = limits.reduce<(typeof limits)[number] | null>((a, l) => (!a || l.percent > a.percent ? l : a), null)

  if (!top && ctxPct === null && usage.costUsd === undefined && !usage.warning) return null

  const pillPct = top ? Math.round(top.percent) : ctxPct ?? 0
  const pillText = top
    ? `${top.label.replace(' limit', '').replace('Weekly', '7d').replace('5-hour', '5h')} ${pillPct}%`
    : ctxPct !== null
      ? `ctx ${ctxPct}%`
      : `$${(usage.costUsd ?? 0).toFixed(2)}`

  return (
    <div className="usage" ref={rootRef}>
      <button
        className={`usage-pill ${usage.warning ? 'warn' : top || ctxPct !== null ? level(pillPct) : ''}`}
        onClick={() => setOpen((o) => !o)}
        title="Usage"
      >
        <span className="usage-ring" style={{ ['--p' as any]: `${pillPct}%` }} />
        {pillText}
      </button>

      {open && (
        <div className="usage-pop">
          <div className="usage-head">
            <span>usage</span>
            {usage.plan !== undefined && (
              <span className="usage-plan">{usage.plan ? `${usage.plan} plan` : 'API key'}</span>
            )}
          </div>

          {usage.warning && <div className="usage-warning">{usage.warning}</div>}

          {limits.map((l) => (
            <div key={l.id} className="usage-row">
              <div className="usage-row-top">
                <span>{l.label}</span>
                <span className="usage-num">{Math.round(l.percent)}%</span>
              </div>
              <Bar pct={l.percent} />
              <div className="usage-sub">{fmtReset(l.resetsAt)}</div>
            </div>
          ))}

          {agent === 'claude' && usage.plan === null && limits.length === 0 && (
            <div className="usage-note">Plan limits only apply when signed in with a Claude subscription.</div>
          )}

          {usage.context && (
            <div className="usage-row">
              <div className="usage-row-top">
                <span>Context window</span>
                <span className="usage-num">{fmtTokens(usage.context.used)} / {fmtTokens(usage.context.max)}</span>
              </div>
              <Bar pct={ctxPct ?? 0} />
            </div>
          )}

          {usage.costUsd !== undefined && (
            <div className="usage-row usage-row-top">
              <span>Cost this session</span>
              <span className="usage-num">${usage.costUsd.toFixed(usage.costUsd < 1 ? 3 : 2)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
