import { useEffect, useState } from 'react'
import { useAppStore } from '@/store/appStore'
import { queryBoard } from '@/lib/serialQuery'

type Mode = 'choose' | 'serial' | 'serial-init' | 'serial-enroll' | 'lora'

type Props = {
  onClose: () => void
}

export function AddDeviceFlow({ onClose }: Props) {
  const [mode, setMode] = useState<Mode>('choose')
  const [ports, setPorts] = useState<
    { path: string; manufacturer?: string; serialNumber?: string }[]
  >([])
  const [portPath, setPortPath] = useState('')
  const [uidInput, setUidInput] = useState('')
  const [role, setRole] = useState<'master' | 'slave'>('slave')
  const upsertDevice = useAppStore((s) => s.upsertDevice)
  const removeDevicesByComPath = useAppStore((s) => s.removeDevicesByComPath)
  const persistDevices = useAppStore((s) => s.persistDevices)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const devices = useAppStore((s) => s.devices)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const masterDevice = devices.find((d) => d.deviceCode === masterDeviceCode)
  const masterConnected = Boolean(
    masterDevice?.comPath && connectedPaths.includes(masterDevice.comPath)
  )

  useEffect(() => {
    void window.lapTimer.serial.list().then(setPorts)
  }, [])

  const finishAdd = async (opts: {
    deviceCode: string
    serialConnected: boolean
    deviceRole?: 'master' | 'slave'
    comPath?: string
    serialNumber?: string
    initialized?: boolean
  }) => {
    upsertDevice({
      deviceCode: opts.deviceCode,
      role: opts.deviceRole,
      initialized: opts.initialized,
      comPath: opts.comPath,
      serialNumber: opts.serialNumber,
      serialConnected: opts.serialConnected,
      loraConnected: false,
      lastSeenSerialMs: opts.serialConnected ? Date.now() : undefined,
      addedAtMs: Date.now()
    })
    await persistDevices()
    onClose()
  }

  const selectedPort = ports.find((p) => p.path === portPath)

  const ensurePortOpen = async () => {
    if (!portPath) {
      alert('Choose a COM port first.')
      return false
    }
    const res = await window.lapTimer.serial.open(portPath)
    if (!res.ok) {
      alert(res.error ?? 'Open failed')
      return false
    }
    return true
  }

  const handleInitialize = async () => {
    if (!(await ensurePortOpen())) {
      return
    }
    try {
      const before = await queryBoard(portPath)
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
      const initRes = await window.lapTimer.serial.writeLine(portPath, initCmd)
      if (!initRes.ok) {
        alert(initRes.error ?? 'Init failed')
        return
      }
      const after = await queryBoard(portPath)
      removeDevicesByComPath(portPath)
      await finishAdd({
        deviceCode: after.deviceCode,
        serialConnected: true,
        deviceRole: after.role,
        comPath: portPath,
        serialNumber: selectedPort?.serialNumber,
        initialized: after.initialized
      })
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Init failed')
    }
  }

  const handleEnroll = async () => {
    if (!(await ensurePortOpen())) {
      return
    }
    try {
      const board = await queryBoard(portPath)
      removeDevicesByComPath(portPath)
      await finishAdd({
        deviceCode: board.deviceCode,
        serialConnected: true,
        deviceRole: board.role,
        comPath: portPath,
        serialNumber: selectedPort?.serialNumber,
        initialized: board.initialized
      })
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Enroll failed')
    }
  }

  const handleLoraConfirm = async () => {
    const deviceCode = uidInput.trim().toUpperCase()
    if (!masterConnected || !masterDevice?.comPath) {
      alert('Connect to role master USB first (header Connect).')
      return
    }
    if (!deviceCode) {
      alert('Enter the target device code first.')
      return
    }
    await window.lapTimer.serial.writeLine(masterDevice.comPath, 'ping')
    const existing = useAppStore.getState().devices.find((d) => d.deviceCode === deviceCode)
    upsertDevice({
      deviceCode,
      role: existing?.role,
      initialized: existing?.initialized,
      serialConnected: existing?.serialConnected ?? false,
      loraConnected: existing?.loraConnected ?? false,
      comPath: existing?.comPath,
      serialNumber: existing?.serialNumber,
      addedAtMs: existing?.addedAtMs ?? Date.now()
    })
    await persistDevices()
    onClose()
  }

  return (
    <div className="add-flow-overlay">
      <button type="button" className="ghost" style={{ alignSelf: 'flex-start' }} onClick={onClose}>
        Cancel
      </button>

      {mode === 'choose' && (
        <div className="step">
          <h2>Add device</h2>
          <p style={{ color: 'var(--text-muted)' }}>Initialize blank devices, enroll existing USB devices, or register via master LoRa.</p>
          <button type="button" className="primary" onClick={() => setMode('serial')}>
            Add via Serial
          </button>
          <button type="button" className="primary" onClick={() => setMode('lora')}>
            Add via master LoRa
          </button>
        </div>
      )}

      {mode === 'serial' && (
        <div className="step">
          <h2>Serial device flow</h2>
          <label>COM port</label>
          <select value={portPath} onChange={(e) => setPortPath(e.target.value)}>
            <option value="">Select port…</option>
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
          <button type="button" className="primary" onClick={() => setMode('serial-init')}>
            Initialize new device
          </button>
          <button type="button" className="primary" onClick={() => setMode('serial-enroll')}>
            Enroll existing device
          </button>
          <button type="button" className="ghost" onClick={() => setMode('choose')}>
            Back
          </button>
        </div>
      )}

      {mode === 'serial-init' && (
        <div className="step">
          <h2>Initialize new device</h2>
          <p style={{ color: 'var(--text-muted)' }}>
            Use this only for a blank SD card. It writes the role once and generates a fixed device code.
          </p>
          <label>COM port</label>
          <select value={portPath} onChange={(e) => setPortPath(e.target.value)}>
            <option value="">Select port…</option>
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
          <label>Role</label>
          <select value={role} onChange={(e) => setRole(e.target.value as 'master' | 'slave')}>
            <option value="master">Master</option>
            <option value="slave">Slave</option>
          </select>
          <button type="button" className="primary" onClick={() => void handleInitialize()}>
            Initialize
          </button>
          <button type="button" className="ghost" onClick={() => setMode('serial')}>
            Back
          </button>
        </div>
      )}

      {mode === 'serial-enroll' && (
        <div className="step">
          <h2>Enroll existing device</h2>
          <p style={{ color: 'var(--text-muted)' }}>
            Reads the device code and current role without changing settings.
          </p>
          <label>COM port</label>
          <select value={portPath} onChange={(e) => setPortPath(e.target.value)}>
            <option value="">Select port…</option>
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
          <button type="button" className="primary" onClick={() => void handleEnroll()}>
            Enroll
          </button>
          <button type="button" className="ghost" onClick={() => setMode('serial')}>
            Back
          </button>
        </div>
      )}

      {mode === 'lora' && (
        <div className="step">
          <h2>Add via LoRa</h2>
          <p style={{ color: 'var(--text-muted)' }}>
            Master must be USB-connected. Device appears when RF traffic is heard.
          </p>
          <label>Device code</label>
          <input value={uidInput} onChange={(e) => setUidInput(e.target.value)} type="text" />
          <button type="button" className="primary" onClick={() => void handleLoraConfirm()}>
            Register and ping
          </button>
          <button type="button" className="ghost" onClick={() => setMode('choose')}>
            Back
          </button>
        </div>
      )}
    </div>
  )
}
