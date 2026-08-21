import { useEffect, useState } from 'react'
import { useAppStore } from '@/store/appStore'
import { queryBoard } from '@/lib/serialQuery'
import { SettingsView } from '@/views/SettingsView'
import { DevicesView } from '@/views/DevicesView'
import { LogsView } from '@/views/LogsView'
import { CommandView } from '@/views/CommandView'
import { TimeSyncView } from '@/views/TimeSyncView'

export function AppShell() {
  const view = useAppStore((s) => s.view)
  const devices = useAppStore((s) => s.devices)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const setView = useAppStore((s) => s.setView)
  const setPortStatus = useAppStore((s) => s.setPortStatus)
  const ingestEvent = useAppStore((s) => s.ingestEvent)
  const loadDevices = useAppStore((s) => s.loadDevices)
  const loadAppSettings = useAppStore((s) => s.loadAppSettings)
  const upsertDevice = useAppStore((s) => s.upsertDevice)
  const persistDevices = useAppStore((s) => s.persistDevices)

  const [ports, setPorts] = useState<
    { path: string; serialNumber?: string; manufacturer?: string }[]
  >([])
  const [pickPort, setPickPort] = useState('')
  const [showConnect, setShowConnect] = useState(false)
  const masterDevice = devices.find((device) => device.deviceCode === masterDeviceCode)
  const masterConnected = Boolean(
    masterDevice?.comPath && connectedPaths.includes(masterDevice.comPath)
  )
  const masterPath = masterDevice?.comPath

  useEffect(() => {
    void loadDevices()
    void loadAppSettings()
    const unsubLine = window.lapTimer.serial.onLine((obj) => ingestEvent(obj))
    const unsubStatus = window.lapTimer.serial.onStatus((status) => setPortStatus(status))
    void window.lapTimer.serial.list().then(setPorts)
    return () => {
      unsubLine()
      unsubStatus()
    }
  }, [ingestEvent, loadDevices, loadAppSettings, setPortStatus])

  const connectMaster = async () => {
    if (!pickPort) {
      return
    }
    const res = await window.lapTimer.serial.open(pickPort)
    if (!res.ok) {
      alert(res.error ?? 'Connect failed')
      return
    }
    const board = await queryBoard(pickPort)
    if (board.role !== 'master') {
      await window.lapTimer.serial.close(pickPort)
      alert('Selected COM port is not configured as a master device.')
      return
    }
    upsertDevice({
      deviceCode: board.deviceCode,
      role: board.role,
      initialized: board.initialized,
      status: 'ready',
      comPath: pickPort,
      serialConnected: true,
      addedAtMs: Date.now()
    })
    await persistDevices()
    setShowConnect(false)
  }

  const disconnectMaster = async () => {
    if (masterPath) {
      await window.lapTimer.serial.close(masterPath)
    }
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1>Lap Timer</h1>
        <div className="header-actions">
          <button
            type="button"
            className={`ghost${view === 'devices' ? ' active' : ''}`}
            onClick={() => setView('devices')}
          >
            Devices
          </button>
          <button
            type="button"
            className={`ghost${view === 'logs' ? ' active' : ''}`}
            onClick={() => setView('logs')}
          >
            Logs
          </button>
          <button
            type="button"
            className={`ghost${view === 'timesync' ? ' active' : ''}`}
            onClick={() => setView('timesync')}
          >
            Time Sync
          </button>
          <button
            type="button"
            className={`ghost${view === 'settings' ? ' active' : ''}`}
            onClick={() => setView('settings')}
          >
            Settings
          </button>
          <button
            type="button"
            className={`ghost${view === 'command' ? ' active' : ''}`}
            onClick={() => setView('command')}
          >
            Command
          </button>
          <span className={`pill${masterConnected ? ' connected' : ' disconnected'}`}>
            <span className="dot" />
            {masterConnected ? `Master ${masterPath ?? ''}` : 'Master disconnected'}
          </span>
          {masterConnected ? (
            <button type="button" className="ghost" onClick={() => void disconnectMaster()}>
              Disconnect
            </button>
          ) : (
            <button type="button" className="primary" onClick={() => setShowConnect(true)}>
              Connect
            </button>
          )}
        </div>
      </header>

      <main className={`main-canvas${view === 'command' ? ' command-canvas' : ''}`}>
        {view === 'devices' ? (
          <DevicesView />
        ) : view === 'logs' ? (
          <LogsView />
        ) : view === 'timesync' ? (
          <TimeSyncView />
        ) : view === 'settings' ? (
          <SettingsView />
        ) : (
          <CommandView />
        )}
      </main>

      {showConnect && (
        <div className="add-flow-overlay" style={{ zIndex: 300 }}>
          <div className="step">
            <h2>Connect role master</h2>
            <select value={pickPort} onChange={(e) => setPickPort(e.target.value)}>
              <option value="">Select COM port…</option>
              {ports.map((p) => (
                <option key={p.path} value={p.path}>
                  {(() => {
                    const existing = devices.find((d) => d.comPath === p.path)
                    if (!existing) {
                      return p.path
                    }
                    return `${p.path}${existing.role === 'master' ? ' (master added)' : ' (added)'}`
                  })()}
                </option>
              ))}
            </select>
            <button type="button" className="primary" onClick={() => void connectMaster()}>
              Connect
            </button>
            <button type="button" className="ghost" onClick={() => setShowConnect(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
