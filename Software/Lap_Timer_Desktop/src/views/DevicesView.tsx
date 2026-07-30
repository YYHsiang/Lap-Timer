import { OtaaSetupSheet } from '@/components/OtaaSetupSheet'
import { DeviceSettingsSheet } from '@/components/DeviceSettingsSheet'
import { useAppStore, displayDeviceTitle, provisionalDeviceCode } from '@/store/appStore'
import { queryBoard } from '@/lib/serialQuery'
import { useState } from 'react'
import { DeviceCard } from '@/components/DeviceCard'
import { DeviceDetailSheet } from '@/components/DeviceDetailSheet'
import { InitializeDeviceSheet } from '@/components/InitializeDeviceSheet'
import { AddDeviceFlow } from '@/components/AddDeviceFlow'

function waitForReset(comPath: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub()
      reject(new Error('Reset timed out'))
    }, timeoutMs)
    const unsub = window.lapTimer.serial.onLine((evt) => {
      if (evt.comPath !== comPath) {
        return
      }
      const evtName = String(evt.evt ?? '')
      if (evtName === 'reset_ok') {
        clearTimeout(timer)
        unsub()
        resolve()
        return
      }
      if (evtName === 'device' && evt.initialized === false) {
        clearTimeout(timer)
        unsub()
        resolve()
      }
    })
  })
}

export function DevicesView() {
  const devices = useAppStore((s) => s.devices)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const selectedDeviceCode = useAppStore((s) => s.selectedDeviceCode)
  const showAddFlow = useAppStore((s) => s.showAddFlow)
  const events = useAppStore((s) => s.events)
  const setSelectedDeviceCode = useAppStore((s) => s.setSelectedDeviceCode)
  const setShowAddFlow = useAppStore((s) => s.setShowAddFlow)
  const upsertDevice = useAppStore((s) => s.upsertDevice)
  const removeDevice = useAppStore((s) => s.removeDevice)
  const removeDevicesByComPath = useAppStore((s) => s.removeDevicesByComPath)
  const persistDevices = useAppStore((s) => s.persistDevices)

  const [showOtaa, setShowOtaa] = useState(false)
  const [showSettings, setShowSettings] = useState(false)

  const selected = devices.find((d) => d.deviceCode === selectedDeviceCode)

  const masterDevices = devices.filter((d) => d.role === 'master')
  const slaveDevices = devices.filter((d) => d.role === 'slave')
  const otherDevices = devices.filter((d) => d.role !== 'master' && d.role !== 'slave')

  const sendCmdToSelected = async (cmd: string) => {
    if (!selected?.comPath || !connectedPaths.includes(selected.comPath)) {
      return
    }
    await window.lapTimer.serial.writeLine(selected.comPath, cmd)
  }

  const toggleSerial = async () => {
    if (!selected?.comPath) {
      alert('This device does not have a saved COM port.')
      return
    }

    const isConnected = connectedPaths.includes(selected.comPath)
    if (isConnected) {
      await window.lapTimer.serial.close(selected.comPath)
      return
    }

    try {
      const openRes = await window.lapTimer.serial.open(selected.comPath)
      if (!openRes.ok) {
        alert(openRes.error ?? 'Reconnect failed')
        return
      }

      const board = await queryBoard(selected.comPath)
      removeDevicesByComPath(selected.comPath)
      if (!board.initialized) {
        const code = provisionalDeviceCode('needs_init', selected.comPath)
        upsertDevice({
          deviceCode: code,
          role: board.role,
          initialized: false,
          status: 'needs_init',
          comPath: selected.comPath,
          serialNumber: selected.serialNumber,
          serialConnected: true,
          lastSeenSerialMs: Date.now()
        })
        await persistDevices()
        setSelectedDeviceCode(code)
        return
      }

      upsertDevice({
        deviceCode: board.deviceCode,
        role: board.role,
        initialized: board.initialized,
        status: 'ready',
        comPath: selected.comPath,
        serialNumber: selected.serialNumber,
        serialConnected: true,
        lastSeenSerialMs: Date.now(),
        uid64: board.uid64,
        devEui: board.devEui,
        appEui: board.appEui,
        joinIntervalMs: board.joinIntervalMs,
        joined: board.joined,
        devAddr: board.devAddr
      })
      await persistDevices()
      setSelectedDeviceCode(board.deviceCode)
    } catch (error) {
      removeDevicesByComPath(selected.comPath)
      const code = provisionalDeviceCode('error', selected.comPath)
      upsertDevice({
        deviceCode: code,
        comPath: selected.comPath,
        serialNumber: selected.serialNumber,
        status: 'error',
        probeError: error instanceof Error ? error.message : 'Not a Teensy / no response',
        serialConnected: true,
        lastSeenSerialMs: Date.now()
      })
      await persistDevices()
      setSelectedDeviceCode(code)
    }
  }

  const resetSelected = async () => {
    if (!selected?.comPath || !connectedPaths.includes(selected.comPath)) {
      return
    }
    const label = displayDeviceTitle(selected) || selected.comPath || selected.deviceCode
    const confirmed = window.confirm(
      `Reset ${label}? SD settings will be cleared and you must init again. Role is preserved.`
    )
    if (!confirmed) {
      return
    }

    const comPath = selected.comPath
    const serialNumber = selected.serialNumber
    const role = selected.role
    const uid64 = selected.uid64
    const devEui = selected.devEui ?? selected.uid64

    await window.lapTimer.serial.writeLine(comPath, 'reset')

    try {
      await waitForReset(comPath, 8000)
    } catch {
      alert('Reset timed out; device may still be resetting.')
    }

    removeDevicesByComPath(comPath)
    const code = provisionalDeviceCode('needs_init', comPath)
    upsertDevice({
      deviceCode: code,
      role,
      initialized: false,
      status: 'needs_init',
      comPath,
      serialNumber,
      uid64,
      devEui,
      serialConnected: true,
      lastSeenSerialMs: Date.now()
    })
    await persistDevices()
    setSelectedDeviceCode(code)
  }

  const deleteSelected = async () => {
    if (!selected) {
      return
    }
    const label = displayDeviceTitle(selected) || selected.comPath || selected.deviceCode
    const confirmed = window.confirm(`Delete device ${label}? This will disconnect it first.`)
    if (!confirmed) {
      return
    }
    if (selected.comPath) {
      await window.lapTimer.serial.close(selected.comPath)
    }
    removeDevice(selected.deviceCode)
    await persistDevices()
    setSelectedDeviceCode(null)
  }

  return (
    <>
      {devices.length === 0 ? (
        <div className="empty-state">
          <p>No devices yet</p>
          <button type="button" className="primary" onClick={() => setShowAddFlow(true)}>
            Add device
          </button>
        </div>
      ) : (
        <>
          <div style={{ marginBottom: 20 }}>
            <button type="button" className="primary" onClick={() => setShowAddFlow(true)}>
              Add device
            </button>
          </div>
          <div className="device-layout">
            <div className="device-column-master">
              {masterDevices.map((d) => (
                <DeviceCard
                  key={d.deviceCode}
                  device={d}
                  connectedPaths={connectedPaths}
                  selected={d.deviceCode === selectedDeviceCode}
                  onClick={() => setSelectedDeviceCode(d.deviceCode)}
                />
              ))}
            </div>
            <div className="device-column-slaves">
              <div className="device-grid">
                {slaveDevices.map((d) => (
                  <DeviceCard
                    key={d.deviceCode}
                    device={d}
                    connectedPaths={connectedPaths}
                    selected={d.deviceCode === selectedDeviceCode}
                    onClick={() => setSelectedDeviceCode(d.deviceCode)}
                  />
                ))}
              </div>
              {otherDevices.length > 0 && (
                <div className="device-grid device-grid-other" style={{ marginTop: 20 }}>
                  {otherDevices.map((d) => (
                    <DeviceCard
                      key={d.deviceCode}
                      device={d}
                      connectedPaths={connectedPaths}
                      selected={d.deviceCode === selectedDeviceCode}
                      onClick={() => setSelectedDeviceCode(d.deviceCode)}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {selected && selected.status === 'needs_init' && (
        <InitializeDeviceSheet
          device={selected}
          onClose={() => setSelectedDeviceCode(null)}
          onInitialized={(deviceCode) => setSelectedDeviceCode(deviceCode)}
        />
      )}

      {selected && selected.status !== 'needs_init' && selected.status !== 'probing' && (
        <DeviceDetailSheet
          device={selected}
          connectedPaths={connectedPaths}
          events={events}
          onClose={() => setSelectedDeviceCode(null)}
          onLinkCheck={() => void sendCmdToSelected('lw linkcheck 5000')}
          onOtaa={() => setShowOtaa(true)}
          onReset={() => void resetSelected()}
          onSettings={() => setShowSettings(true)}
          onToggleSerial={() => void toggleSerial()}
          onDelete={() => void deleteSelected()}
          commandsEnabled={
            Boolean(selected?.comPath && connectedPaths.includes(selected.comPath)) &&
            selected.status === 'ready'
          }
          linkCheckEnabled={
            Boolean(selected?.comPath && connectedPaths.includes(selected.comPath)) &&
            selected.status === 'ready' &&
            (selected.role !== 'slave' || selected.joined === true)
          }
        />
      )}

      {showOtaa && selected && (
        <OtaaSetupSheet device={selected} onClose={() => setShowOtaa(false)} />
      )}

      {showSettings && selected && (
        <DeviceSettingsSheet device={selected} onClose={() => setShowSettings(false)} />
      )}

      {showAddFlow && <AddDeviceFlow onClose={() => setShowAddFlow(false)} />}
    </>
  )
}
