import { useState } from 'react'
import type { Device } from '@/store/appStore'
import { provisionalDeviceCode, useAppStore } from '@/store/appStore'
import { queryBoard } from '@/lib/serialQuery'

type Props = {
  device: Device
  onClose: () => void
  onInitialized: (deviceCode: string) => void
}

export function InitializeDeviceSheet({ device, onClose, onInitialized }: Props) {
  const [role, setRole] = useState<'master' | 'slave'>('slave')
  const [busy, setBusy] = useState(false)
  const upsertDevice = useAppStore((s) => s.upsertDevice)
  const removeDevicesByComPath = useAppStore((s) => s.removeDevicesByComPath)
  const persistDevices = useAppStore((s) => s.persistDevices)

  const handleInitialize = async () => {
    if (!device.comPath) {
      alert('This device does not have a COM port.')
      return
    }
    setBusy(true)
    try {
      const openRes = await window.lapTimer.serial.open(device.comPath)
      if (!openRes.ok) {
        alert(openRes.error ?? 'Open failed')
        return
      }

      const before = await queryBoard(device.comPath)
      let initCmd = `init ${role}`
      if (before.initialized) {
        const confirmed = window.confirm(
          `This device is already initialized as ${before.role ?? 'unknown'} with code ${before.deviceCode || '(blank)'}. Continue and regenerate the device code?`
        )
        if (!confirmed) {
          return
        }
        initCmd = `init ${role} force`
      }

      const initRes = await window.lapTimer.serial.writeLine(device.comPath, initCmd)
      if (!initRes.ok) {
        alert(initRes.error ?? 'Init failed')
        return
      }

      const after = await queryBoard(device.comPath)
      if (!after.deviceCode) {
        alert('Initialize completed but no device code was returned.')
        return
      }

      removeDevicesByComPath(device.comPath)
      upsertDevice({
        deviceCode: after.deviceCode,
        role: after.role,
        initialized: after.initialized,
        status: 'ready',
        comPath: device.comPath,
        serialNumber: device.serialNumber,
        serialConnected: true,
        loraConnected: false,
        lastSeenSerialMs: Date.now(),
        addedAtMs: device.addedAtMs
      })
      await persistDevices()
      onInitialized(after.deviceCode)
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Init failed')
      if (device.comPath) {
        removeDevicesByComPath(device.comPath)
        upsertDevice({
          deviceCode: provisionalDeviceCode('error', device.comPath),
          comPath: device.comPath,
          serialNumber: device.serialNumber,
          status: 'error',
          probeError: error instanceof Error ? error.message : 'Init failed',
          serialConnected: true,
          loraConnected: false,
          lastSeenSerialMs: Date.now(),
          addedAtMs: device.addedAtMs
        })
        await persistDevices()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} aria-hidden />
      <div className="detail-sheet" role="dialog" aria-label="Initialize device">
        <div className="sheet-handle" />
        <h2>Initialize new device</h2>
        <p style={{ color: 'var(--text-muted)', margin: 0 }}>
          {device.comPath ?? 'Unknown COM'} · Device ID is generated automatically on initialize.
        </p>

        <label className="sheet-field-label">Role</label>
        <select
          className="sheet-select"
          value={role}
          onChange={(e) => setRole(e.target.value as 'master' | 'slave')}
          disabled={busy}
        >
          <option value="master">Master</option>
          <option value="slave">Slave</option>
        </select>

        <p style={{ color: 'var(--text-muted)', marginTop: 16 }}>
          Device ID: <span style={{ fontFamily: 'var(--mono)' }}>Assigned on initialize</span>
        </p>

        <div className="sheet-actions">
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void handleInitialize()}
          >
            {busy ? 'Initializing…' : 'Initialize'}
          </button>
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    </>
  )
}
