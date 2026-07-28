import { useAppStore } from '@/store/appStore'
import { queryBoard } from '@/lib/serialQuery'
import { DeviceCard } from '@/components/DeviceCard'
import { DeviceDetailSheet } from '@/components/DeviceDetailSheet'
import { AddDeviceFlow } from '@/components/AddDeviceFlow'

export function DevicesView() {
  const devices = useAppStore((s) => s.devices)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const selectedDeviceCode = useAppStore((s) => s.selectedDeviceCode)
  const showAddFlow = useAppStore((s) => s.showAddFlow)
  const events = useAppStore((s) => s.events)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const setSelectedDeviceCode = useAppStore((s) => s.setSelectedDeviceCode)
  const setShowAddFlow = useAppStore((s) => s.setShowAddFlow)
  const upsertDevice = useAppStore((s) => s.upsertDevice)
  const removeDevice = useAppStore((s) => s.removeDevice)
  const removeDevicesByComPath = useAppStore((s) => s.removeDevicesByComPath)
  const persistDevices = useAppStore((s) => s.persistDevices)
  const masterDevice = devices.find((d) => d.deviceCode === masterDeviceCode)
  const masterConnected = Boolean(
    masterDevice?.comPath && connectedPaths.includes(masterDevice.comPath)
  )

  const selected = devices.find((d) => d.deviceCode === selectedDeviceCode)

  const sendCmd = async (cmd: string) => {
    if (!masterDevice?.comPath) {
      return
    }
    await window.lapTimer.serial.writeLine(masterDevice.comPath, cmd)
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
      upsertDevice({
        deviceCode: board.deviceCode,
        role: board.role,
        initialized: board.initialized,
        comPath: selected.comPath,
        serialNumber: selected.serialNumber,
        serialConnected: true,
        lastSeenSerialMs: Date.now()
      })
      await persistDevices()
      setSelectedDeviceCode(board.deviceCode)
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Reconnect failed')
    }
  }

  const deleteSelected = async () => {
    if (!selected) {
      return
    }
    const confirmed = window.confirm(`Delete device ${selected.deviceCode}? This will disconnect it first.`)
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
          <div className="device-grid">
            {devices.map((d) => (
              <DeviceCard
                key={d.deviceCode}
                device={d}
                connectedPaths={connectedPaths}
                selected={d.deviceCode === selectedDeviceCode}
                onClick={() => setSelectedDeviceCode(d.deviceCode)}
              />
            ))}
          </div>
        </>
      )}

      {selected && (
        <DeviceDetailSheet
          device={selected}
          connectedPaths={connectedPaths}
          events={events}
          onClose={() => setSelectedDeviceCode(null)}
          onPing={() => void sendCmd('ping')}
          onRadioInit={() => void sendCmd('radio init')}
          onToggleSerial={() => void toggleSerial()}
          onDelete={() => void deleteSelected()}
          commandsEnabled={masterConnected}
        />
      )}

      {showAddFlow && <AddDeviceFlow onClose={() => setShowAddFlow(false)} />}
    </>
  )
}
