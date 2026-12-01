import { useState } from 'react'
import type { ChatItem } from '../../shared/chat'
import { highlight } from '../lib/markdown'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

const MAX_OUTPUT = 6000

/** A short label for the card header: the command, path, pattern... */
function summarize(item: ToolItem): string {
  const input = item.input as Record<string, unknown> | undefined
  if (input && typeof input === 'object') {
    for (const k of ['command', 'file_path', 'filePath', 'path', 'pattern', 'url', 'query', 'description', 'prompt']) {
      const v = input[k]
      if (typeof v === 'string' && v) return v.split('\n')[0]
    }
  }
  return item.title ?? ''
}

/** Before/after text when the input describes an edit (Claude, pi and opencode spell it differently). */
function editOf(name: string, input: unknown): { path?: string; before: string; after: string } | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  const path = (o.file_path ?? o.filePath ?? o.path) as string | undefined
  const before = o.old_string ?? o.oldString ?? o.oldText
  const after = o.new_string ?? o.newString ?? o.newText
  if (typeof before === 'string' && typeof after === 'string') return { path, before, after }
  const content = o.content
  if (typeof content === 'string' && path && /write/i.test(name)) return { path, before: '', after: content }
  return null
}

function icon(name: string): string {
  const n = name.toLowerCase()
  if (/bash|shell|exec|command|terminal/.test(n)) return '$'
  if (/edit|write|patch|multiedit/.test(n)) return '✎'
  if (/read|view|cat/.test(n)) return '◧'
  if (/grep|glob|search|find|ls|list/.test(n)) return '⌕'
  if (/fetch|web|http/.test(n)) return '↗'
  if (/task|agent/.test(n)) return '◇'
  if (/todo|plan/.test(n)) return '☐'
  return '•'
}

export default function ToolCard({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(false)
  const [full, setFull] = useState(false)
  const summary = summarize(item)
  const edit = editOf(item.name, item.input)
  const output = item.output ?? ''
  const shown = full || output.length <= MAX_OUTPUT ? output : output.slice(0, MAX_OUTPUT)

  return (
    <div className={`tool ${item.status} ${open ? 'open' : ''}`}>
      <button className="tool-head" onClick={() => setOpen((o) => !o)}>
        <span className="tool-icon">{icon(item.name)}</span>
        <span className="tool-name">{item.name}</span>
        <span className="tool-summary">{summary}</span>
        <span className="tool-status">
          {item.status === 'running' ? <span className="spinner" /> : item.status === 'done' ? '✓' : '✗'}
        </span>
      </button>
      {open && (
        <div className="tool-body">
          {edit ? (
            <Diff before={edit.before} after={edit.after} />
          ) : item.input !== undefined ? (
            <pre className="tool-pre">{typeof item.input === 'string' ? item.input : JSON.stringify(item.input, null, 2)}</pre>
          ) : null}
          {output && (
            <>
              <div className="tool-label">{item.status === 'error' ? 'error' : 'output'}</div>
              <pre className="tool-pre output">{shown}</pre>
              {shown.length < output.length && (
                <button className="ghost-btn small" onClick={() => setFull(true)}>
                  show all ({Math.round(output.length / 1000)}k chars)
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Line diff via LCS; falls back to "all removed, all added" for very large inputs. */
function Diff({ before, after }: { before: string; after: string }) {
  const a = before ? before.split('\n') : []
  const b = after.split('\n')
  const rows: { t: ' ' | '-' | '+'; s: string }[] = []
  if (a.length * b.length > 250_000) {
    a.forEach((s) => rows.push({ t: '-', s }))
    b.forEach((s) => rows.push({ t: '+', s }))
  } else {
    const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0))
    for (let i = a.length - 1; i >= 0; i--)
      for (let j = b.length - 1; j >= 0; j--)
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    let i = 0, j = 0
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { rows.push({ t: ' ', s: a[i] }); i++; j++ }
      else if (dp[i + 1][j] >= dp[i][j + 1]) rows.push({ t: '-', s: a[i++] })
      else rows.push({ t: '+', s: b[j++] })
    }
    while (i < a.length) rows.push({ t: '-', s: a[i++] })
    while (j < b.length) rows.push({ t: '+', s: b[j++] })
  }
  return (
    <pre className="diff">
      {rows.map((r, k) => (
        <div key={k} className={`diff-line ${r.t === '-' ? 'del' : r.t === '+' ? 'add' : ''}`}>
          <span className="diff-sign">{r.t}</span>
          <span dangerouslySetInnerHTML={{ __html: highlight(r.s) || ' ' }} />
        </div>
      ))}
    </pre>
  )
}
