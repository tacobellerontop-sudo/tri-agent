import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { AgentConfig } from '../App'

const THEME = {
  background:        '#000000',
  foreground:        '#e8e8e8',
  cursor:            '#ffffff',
  cursorAccent:      '#000000',
  selectionBackground: 'rgba(255,255,255,0.15)',
  black:             '#000000',
  red:               '#cc5555',
  green:             '#88bb88',
  yellow:            '#bbbb88',
  blue:              '#8888cc',
  magenta:           '#bb88bb',
  cyan:              '#88bbbb',
  white:             '#cccccc',
  brightBlack:       '#444444',
  brightRed:         '#ff7777',
  brightGreen:       '#aaddaa',
  brightYellow:      '#ffff99',
  brightBlue:        '#aaaaff',
  brightMagenta:     '#ffaaff',
  brightCyan:        '#aaffff',
  brightWhite:       '#ffffff',
}

interface ChatProps {
  config: AgentConfig
}

export default function Chat({ config }: ChatProps) {
  const mountRef = useRef<HTMLDivElement>(null)
  const termRef  = useRef<Terminal | null>(null)
  const fitRef   = useRef<FitAddon | null>(null)
  const [alive, setAlive] = useState(true)

  useEffect(() => {
    const el = mountRef.current
    if (!el) return

    const term = new Terminal({
      theme:       THEME,
      fontFamily:  "'Cascadia Code', 'Fira Code', 'Courier New', monospace",
      fontSize:    13,
      lineHeight:  1.4,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback:  5000,
      allowTransparency: false,
    })

    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)

    // small delay so the element has painted dimensions
    requestAnimationFrame(() => { fit.fit() })

    termRef.current = term
    fitRef.current  = fit

    term.onData((data) => window.electronAPI.sendInput(data))
    term.onResize(({ cols, rows }) => window.electronAPI.resizePty(cols, rows))

    const unsubData = window.electronAPI.onPtyData((data) => term.write(data))
    const unsubExit = window.electronAPI.onPtyExit(() => {
      setAlive(false)
      term.write('\r\n\x1b[2m── process exited ──\x1b[0m\r\n')
    })

    const obs = new ResizeObserver(() => fit.fit())
    obs.observe(el)

    // Now that we're listening, ask main to replay anything the agent printed
    // before this component mounted.
    window.electronAPI.attachPty()

    return () => {
      unsubData()
      unsubExit()
      obs.disconnect()
      term.dispose()
      termRef.current = null
      fitRef.current  = null
    }
  }, [])

  return (
    <div className="chat">
      <div className="terminal-wrapper">
        <div ref={mountRef} className="terminal-inner" />
      </div>

      <div className="status-bar">
        <div className="status-indicator">
          <div className={`status-dot ${alive ? '' : 'dead'}`} />
          <span>{alive ? `${config.agent} running` : 'exited'}</span>
        </div>
        <span>{config.model}</span>
      </div>
    </div>
  )
}
