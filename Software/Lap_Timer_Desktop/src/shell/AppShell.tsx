import { useEffect } from 'react'
import { useAppStore, type AppView } from '@/store/appStore'
import { SettingsView } from '@/views/SettingsView'
import { DevicesView } from '@/views/DevicesView'
import { LogsView } from '@/views/LogsView'
import { TimeSyncView } from '@/views/TimeSyncView'
import { TimerView } from '@/views/TimerView'

const TABS: { view: AppView; label: string }[] = [
  { view: 'devices', label: 'Devices' },
  { view: 'timesync', label: 'Time Sync' },
  { view: 'timer', label: 'Timer' },
  { view: 'logs', label: 'Logs' },
  { view: 'settings', label: 'Settings' }
]

const CANVAS_CLASS: Partial<Record<AppView, string>> = {
  timer: ' skidpad-canvas',
  logs: ' logs-canvas'
}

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
  const tickLoraLinks = useAppStore((s) => s.tickLoraLinks)

  const masterPath = devices.find((device) => device.deviceCode === masterDeviceCode)?.comPath
  const masterConnected = Boolean(masterPath && connectedPaths.includes(masterPath))
  const tabsLocked = samplingSessionActive && view === 'timesync'

  useEffect(() => {
    void loadDevices()
    void loadAppSettings()
    void useAppStore.getState().loadSkidpadSettings()
    void useAppStore.getState().loadAutoxSettings()
    void useAppStore.getState().loadEventLogPath()
    const unsubLine = window.lapTimer.serial.onLine((obj) => ingestEvent(obj))
    const unsubStatus = window.lapTimer.serial.onStatus((status) => setPortStatus(status))
    return () => {
      unsubLine()
      unsubStatus()
    }
  }, [ingestEvent, loadDevices, loadAppSettings, setPortStatus])

  useEffect(() => {
    const id = window.setInterval(() => tickLoraLinks(), 1000)
    return () => window.clearInterval(id)
  }, [tickLoraLinks])

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1>Lap Timer</h1>
        <nav className="header-actions" aria-label="Pages">
          {TABS.map((tab) => {
            const locked = tabsLocked && tab.view !== 'timesync'
            return (
              <button
                key={tab.view}
                type="button"
                className={`ghost${view === tab.view ? ' active' : ''}`}
                aria-current={view === tab.view ? 'page' : undefined}
                disabled={locked}
                title={locked ? 'Sampling in progress — cancel first' : undefined}
                onClick={() => setView(tab.view)}
              >
                {tab.label}
              </button>
            )
          })}
        </nav>
        <span
          className={`pill${masterConnected ? ' connected' : ' disconnected'}`}
          role="status"
          title={masterConnected ? `On ${masterPath}` : 'Connect the master from Devices'}
        >
          <span className="dot" />
          {masterConnected ? 'Master connected' : 'Master disconnected'}
        </span>
      </header>

      <main className={`main-canvas${CANVAS_CLASS[view] ?? ''}`}>
        {view === 'timer' ? (
          <TimerView />
        ) : view === 'devices' ? (
          <DevicesView />
        ) : view === 'timesync' ? (
          <TimeSyncView />
        ) : view === 'logs' ? (
          <LogsView />
        ) : (
          <SettingsView />
        )}
      </main>
    </div>
  )
}
