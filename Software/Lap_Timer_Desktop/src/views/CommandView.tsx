import { useEffect, useMemo, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import {
  displayDeviceTitle,
  useAppStore,
  type Device
} from '@/store/appStore'

const MAX_HISTORY_CHARS = 80_000

function captionForPath(path: string, devices: Device[]): string {
  const device = devices.find((d) => d.comPath === path)
  if (!device) {
    return 'Connected port'
  }
  const title = displayDeviceTitle(device)
  const role = device.role ? ` · ${device.role}` : ''
  return `${title}${role}`
}

export function CommandView() {
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const devices = useAppStore((s) => s.devices)
  const [selectedPath, setSelectedPath] = useState<string | null>(null)

  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const selectedPathRef = useRef<string | null>(null)
  const historyRef = useRef<Map<string, string>>(new Map())

  const paths = useMemo(() => [...connectedPaths].sort(), [connectedPaths])

  useEffect(() => {
    selectedPathRef.current = selectedPath
  }, [selectedPath])

  useEffect(() => {
    if (paths.length === 0) {
      setSelectedPath(null)
      return
    }
    if (!selectedPath || !paths.includes(selectedPath)) {
      setSelectedPath(paths[0])
    }
  }, [paths, selectedPath])

  useEffect(() => {
    const host = hostRef.current
    if (!host) {
      return
    }

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: "Consolas, 'SF Mono', monospace",
      fontSize: 14,
      theme: {
        background: '#0d0d0d',
        foreground: '#f5f5f5',
        cursor: '#3b82f6',
        selectionBackground: 'rgba(59, 130, 246, 0.35)'
      },
      convertEol: true,
      scrollback: 5000
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    fit.fit()
    term.focus()

    termRef.current = term
    fitRef.current = fit

    const onDataDisposable = term.onData((data) => {
      const path = selectedPathRef.current
      if (!path) {
        return
      }
      void window.lapTimer.serial.write(path, data)
    })

    const unsubData = window.lapTimer.serial.onData((chunk) => {
      const prev = historyRef.current.get(chunk.comPath) ?? ''
      const next = (prev + chunk.data).slice(-MAX_HISTORY_CHARS)
      historyRef.current.set(chunk.comPath, next)

      if (chunk.comPath === selectedPathRef.current) {
        term.write(chunk.data)
      }
    })

    const onResize = () => {
      fit.fit()
    }
    window.addEventListener('resize', onResize)
    const ro = new ResizeObserver(onResize)
    ro.observe(host)

    return () => {
      window.removeEventListener('resize', onResize)
      ro.disconnect()
      unsubData()
      onDataDisposable.dispose()
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [])

  useEffect(() => {
    const term = termRef.current
    if (!term) {
      return
    }
    term.reset()
    if (selectedPath) {
      const history = historyRef.current.get(selectedPath) ?? ''
      if (history) {
        term.write(history)
      }
      term.focus()
    } else {
      term.write('Connect a device from Devices or Master Connect first.\r\n')
    }
    requestAnimationFrame(() => fitRef.current?.fit())
  }, [selectedPath])

  return (
    <div className="command-view">
      <aside className="command-sidebar">
        <h2>Serial devices</h2>
        {paths.length === 0 ? (
          <p className="command-empty">
            Connect a device from Devices or Master Connect first.
          </p>
        ) : (
          <ul className="command-device-list">
            {paths.map((path) => (
              <li key={path}>
                <button
                  type="button"
                  className={`command-device-item${selectedPath === path ? ' selected' : ''}`}
                  onClick={() => setSelectedPath(path)}
                >
                  <span className="command-device-path">{path}</span>
                  <span className="command-device-caption">{captionForPath(path, devices)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <div className="command-terminal-pane">
        <div className="command-terminal-bar">
          {selectedPath ? `Terminal — ${selectedPath}` : 'No port selected'}
        </div>
        <div className="command-terminal-host" ref={hostRef} />
      </div>
    </div>
  )
}
