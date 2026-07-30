import { useEffect, useState } from 'react'
import { provisionalDeviceCode, useAppStore } from '@/store/appStore'
import { queryBoard } from '@/lib/serialQuery'

type PortInfo = {
  path: string
  manufacturer?: string
  serialNumber?: string
}

type Props = {
  onClose: () => void
}

export function AddDeviceFlow({ onClose }: Props) {
  const [ports, setPorts] = useState<PortInfo[]>([])
  const [selectedPath, setSelectedPath] = useState('')
  const [connecting, setConnecting] = useState(false)
  const devices = useAppStore((s) => s.devices)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const upsertDevice = useAppStore((s) => s.upsertDevice)
  const removeDevicesByComPath = useAppStore((s) => s.removeDevicesByComPath)
  const persistDevices = useAppStore((s) => s.persistDevices)

  useEffect(() => {
    let cancelled = false
    const refresh = async () => {
      const next = await window.lapTimer.serial.list()
      if (!cancelled) {
        setPorts(next)
      }
    }
    void refresh()
    const timer = window.setInterval(() => {
      void refresh()
    }, 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (selectedPath && !ports.some((p) => p.path === selectedPath)) {
      setSelectedPath('')
    }
  }, [ports, selectedPath])

  const selectedPort = ports.find((p) => p.path === selectedPath)

  const portMeta = (path: string) => {
    const device = devices.find((d) => d.comPath === path)
    const isOpen = connectedPaths.includes(path)
    if (isOpen) {
      return { label: 'Connected', className: 'connected' as const }
    }
    if (device) {
      return { label: 'Added', className: 'added' as const }
    }
    return null
  }

  const handleConnect = async () => {
    if (!selectedPath) {
      alert('Select a COM port first.')
      return
    }
    setConnecting(true)
    const probingCode = provisionalDeviceCode('probing', selectedPath)
    removeDevicesByComPath(selectedPath)
    upsertDevice({
      deviceCode: probingCode,
      comPath: selectedPath,
      serialNumber: selectedPort?.serialNumber,
      status: 'probing',
      serialConnected: true,
      loraConnected: false,
      lastSeenSerialMs: Date.now(),
      addedAtMs: Date.now()
    })
    await persistDevices()

    try {
      const openRes = await window.lapTimer.serial.open(selectedPath)
      if (!openRes.ok) {
        removeDevicesByComPath(selectedPath)
        upsertDevice({
          deviceCode: provisionalDeviceCode('error', selectedPath),
          comPath: selectedPath,
          serialNumber: selectedPort?.serialNumber,
          status: 'error',
          probeError: openRes.error ?? 'Failed to open COM port',
          serialConnected: false,
          loraConnected: false,
          addedAtMs: Date.now()
        })
        await persistDevices()
        return
      }

      try {
        const board = await queryBoard(selectedPath)
        removeDevicesByComPath(selectedPath)
        if (!board.initialized) {
          upsertDevice({
            deviceCode: provisionalDeviceCode('needs_init', selectedPath),
            comPath: selectedPath,
            serialNumber: selectedPort?.serialNumber,
            role: board.role,
            initialized: false,
            status: 'needs_init',
            serialConnected: true,
            loraConnected: false,
            lastSeenSerialMs: Date.now(),
            addedAtMs: Date.now()
          })
        } else {
          upsertDevice({
            deviceCode: board.deviceCode,
            comPath: selectedPath,
            serialNumber: selectedPort?.serialNumber,
            role: board.role,
            initialized: true,
            status: 'ready',
            serialConnected: true,
            loraConnected: false,
            lastSeenSerialMs: Date.now(),
            addedAtMs: Date.now(),
            uid64: board.uid64,
            devEui: board.devEui,
            appEui: board.appEui,
            joinIntervalMs: board.joinIntervalMs,
            joined: board.joined,
            devAddr: board.devAddr
          })
        }
        await persistDevices()
      } catch (error) {
        removeDevicesByComPath(selectedPath)
        upsertDevice({
          deviceCode: provisionalDeviceCode('error', selectedPath),
          comPath: selectedPath,
          serialNumber: selectedPort?.serialNumber,
          status: 'error',
          probeError:
            error instanceof Error ? error.message : 'Not a Teensy / no response',
          serialConnected: true,
          loraConnected: false,
          lastSeenSerialMs: Date.now(),
          addedAtMs: Date.now()
        })
        await persistDevices()
      }
    } finally {
      setConnecting(false)
    }
  }

  return (
    <div className="add-flow-overlay">
      <button type="button" className="ghost" style={{ alignSelf: 'flex-start' }} onClick={onClose}>
        Done
      </button>

      <div className="add-serial-page">
        <h2>Add device</h2>
        <p className="add-serial-hint">Connect a Teensy over USB, select its COM port, then Connect.</p>

        {ports.length === 0 ? (
          <div className="usb-empty-state" aria-live="polite">
            <div className="usb-icon" aria-hidden>
              <svg viewBox="0 0 64 64" focusable="false">
                <path
                  d="M28 8h8v12h8v8h-6v12a10 10 0 0 1-10 10h-4a10 10 0 0 1-10-10V28h-6v-8h8V8h8Zm2 4v8h4v-8h-4Zm-10 16v16a6 6 0 0 0 6 6h4a6 6 0 0 0 6-6V28H20Z"
                  fill="currentColor"
                />
              </svg>
            </div>
            <p>Connect Teensy via USB</p>
          </div>
        ) : (
          <>
            <div className="port-grid">
              {ports.map((p) => {
                const meta = portMeta(p.path)
                const selected = selectedPath === p.path
                return (
                  <button
                    key={p.path}
                    type="button"
                    className={`port-card${selected ? ' selected' : ''}${meta ? ` ${meta.className}` : ''}`}
                    onClick={() => setSelectedPath(p.path)}
                  >
                    <div className="port-path">{p.path}</div>
                    <div className="port-caption">
                      {meta ? meta.label : p.manufacturer || 'Serial port'}
                    </div>
                  </button>
                )
              })}
            </div>
            <div className="add-serial-actions">
              <button
                type="button"
                className="primary"
                disabled={!selectedPath || connecting}
                onClick={() => void handleConnect()}
              >
                {connecting ? 'Connecting…' : 'Connect'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
