import { useEffect, useState } from 'react'
import { useAppStore } from '@/store/appStore'
import { queryBoard } from '@/lib/serialQuery'
import { SettingsView } from '@/views/SettingsView'
import { DevicesView } from '@/views/DevicesView'
import { LogsView } from '@/views/LogsView'
import { CommandView } from '@/views/CommandView'
import { TimeSyncView } from '@/views/TimeSyncView'
import { SkidpadView } from '@/views/SkidpadView'
import { AutoxView } from '@/views/AutoxView'

export function AppShell() {
  const view = useAppStore((s) => s.view)
  const devices = useAppStore((s) => s.devices)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const setView = useAppStore((s) => s.setView)
  const samplingSessionActive = useAppStore((s) => s.samplingSessionActive)
  const setPortStatus = useAppStore((s) => s.setPortStatus)
  const ingestEvent = useAppStore((s) => s.ingestEvent)
  const loadDevices = useAppStore((s) => s.loadDevices)
  const loadAppSettings = useAppStore((s) => s.loadAppSettings)
  const upsertDevice = useAppStore((s) => s.upsertDevice)
  const persistDevices = useAppStore((s) => s.persistDevices)
  const tickLoraLinks = useAppStore((s) => s.tickLoraLinks)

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
    void useAppStore.getState().loadSkidpadSettings()
    void useAppStore.getState().loadAutoxSettings()
    void useAppStore.getState().loadEventLogPath()
    const unsubLine = window.lapTimer.serial.onLine((obj) => ingestEvent(obj))
    const unsubStatus = window.lapTimer.serial.onStatus((status) => setPortStatus(status))
    void window.lapTimer.serial.list().then(setPorts)
    return () => {
      unsubLine()
      unsubStatus()
    }
  }, [ingestEvent, loadDevices, loadAppSettings, setPortStatus])

  useEffect(() => {
    const id = window.setInterval(() => tickLoraLinks(), 1000)
    return () => window.clearInterval(id)
  }, [tickLoraLinks])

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

  const trySetView = (next: typeof view) => {
    if (samplingSessionActive && next !== 'timesync') {
      return
    }
    setView(next)
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1>Lap Timer</h1>
        <div className="header-actions">
          <button
            type="button"
            className={`ghost${view === 'devices' ? ' active' : ''}`}
            disabled={samplingSessionActive && view === 'timesync'}
            title={
              samplingSessionActive && view === 'timesync'
                ? 'Sampling in progress — cancel first'
                : undefined
            }
            onClick={() => trySetView('devices')}
          >
            Devices
          </button>
          <button
            type="button"
            className={`ghost${view === 'logs' ? ' active' : ''}`}
            disabled={samplingSessionActive && view === 'timesync'}
            title={
              samplingSessionActive && view === 'timesync'
                ? 'Sampling in progress — cancel first'
                : undefined
            }
            onClick={() => trySetView('logs')}
          >
            Logs
          </button>
          <button
            type="button"
            className={`ghost${view === 'timesync' ? ' active' : ''}`}
            onClick={() => trySetView('timesync')}
          >
            Time Sync
          </button>
          <button
            type="button"
            className={`ghost${view === 'skidpad' ? ' active' : ''}`}
            disabled={samplingSessionActive && view === 'timesync'}
            title={
              samplingSessionActive && view === 'timesync'
                ? 'Sampling in progress — cancel first'
                : undefined
            }
            onClick={() => trySetView('skidpad')}
          >
            Skidpad
          </button>
          <button
            type="button"
            className={`ghost${view === 'autox' ? ' active' : ''}`}
            disabled={samplingSessionActive && view === 'timesync'}
            title={
              samplingSessionActive && view === 'timesync'
                ? 'Sampling in progress — cancel first'
                : undefined
            }
            onClick={() => trySetView('autox')}
          >
            AutoX
          </button>
          <button
            type="button"
            className={`ghost${view === 'settings' ? ' active' : ''}`}
            disabled={samplingSessionActive && view === 'timesync'}
            title={
              samplingSessionActive && view === 'timesync'
                ? 'Sampling in progress — cancel first'
                : undefined
            }
            onClick={() => trySetView('settings')}
          >
            Settings
          </button>
          <button
            type="button"
            className={`ghost${view === 'command' ? ' active' : ''}`}
            disabled={samplingSessionActive && view === 'timesync'}
            title={
              samplingSessionActive && view === 'timesync'
                ? 'Sampling in progress — cancel first'
                : undefined
            }
            onClick={() => trySetView('command')}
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

      <main className={`main-canvas${view === 'command' ? ' command-canvas' : ''}${view === 'skidpad' || view === 'autox' ? ' skidpad-canvas' : ''}`}>
        {view === 'devices' ? (
          <DevicesView />
        ) : view === 'logs' ? (
          <LogsView />
        ) : view === 'timesync' ? (
          <TimeSyncView />
        ) : view === 'skidpad' ? (
          <SkidpadView />
        ) : view === 'autox' ? (
          <AutoxView />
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
