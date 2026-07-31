import type { AppSettings, Device } from '@/store/appStore'
import { useAppStore } from '@/store/appStore'
import { useEffect, useState } from 'react'

type Props = {
  device: Device
  onClose: () => void
}

async function waitForJoinOk(comPath: string, timeoutMs = 15000): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      unsub()
      resolve(false)
    }, timeoutMs)
    const unsub = window.lapTimer.serial.onLine((evt) => {
      if (String(evt.comPath ?? '') !== comPath) {
        return
      }
      if (evt.evt === 'lw_join_ok') {
        clearTimeout(timer)
        unsub()
        resolve(true)
      }
    })
  })
}

export function OtaaSetupSheet({ device, onClose }: Props) {
  const appSettings = useAppStore((s) => s.appSettings)
  const saveAppSettings = useAppStore((s) => s.saveAppSettings)
  const upsertDevice = useAppStore((s) => s.upsertDevice)
  const persistDevices = useAppStore((s) => s.persistDevices)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const devices = useAppStore((s) => s.devices)
  const connectedPaths = useAppStore((s) => s.connectedPaths)

  const [appEui, setAppEui] = useState(device.appEui ?? appSettings.appEui)
  const [appKey, setAppKey] = useState(device.appKey ?? appSettings.appKey)
  const [joinIntervalMs, setJoinIntervalMs] = useState(
    String(device.joinIntervalMs ?? appSettings.joinIntervalMs)
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const devEui = device.devEui ?? device.uid64 ?? ''

  useEffect(() => {
    setAppEui(device.appEui ?? appSettings.appEui)
    setAppKey(device.appKey ?? appSettings.appKey)
    setJoinIntervalMs(String(device.joinIntervalMs ?? appSettings.joinIntervalMs))
  }, [device, appSettings])

  const runSetup = async () => {
    if (!device.comPath || !connectedPaths.includes(device.comPath)) {
      setError('Serial not connected')
      return
    }
    const interval = Number(joinIntervalMs)
    if (appEui.length !== 16 || appKey.length !== 32 || devEui.length !== 16) {
      setError('AppEUI 16 hex, AppKey 32 hex, DevEUI required from board')
      return
    }
    if (Number.isNaN(interval) || interval < 0) {
      setError('Join interval must be >= 0')
      return
    }

    setBusy(true)
    setError(null)
    const path = device.comPath
    const settings: AppSettings = {
      appEui: appEui.toUpperCase(),
      appKey: appKey.toUpperCase(),
      joinIntervalMs: interval,
      region: appSettings.region || 'AS923',
      ulChannel: appSettings.ulChannel ?? 0
    }

    try {
      await saveAppSettings(settings)

      await window.lapTimer.serial.writeLine(path, `lw set appeui ${settings.appEui}`)
      await window.lapTimer.serial.writeLine(path, `lw set appkey ${settings.appKey}`)
      await window.lapTimer.serial.writeLine(path, `lw join interval ${settings.joinIntervalMs}`)

      const master = devices.find((d) => d.deviceCode === masterDeviceCode)
      if (master?.comPath && connectedPaths.includes(master.comPath)) {
        const masterPath = master.comPath
        await window.lapTimer.serial.writeLine(masterPath, `lw set appeui ${settings.appEui}`)
        await window.lapTimer.serial.writeLine(masterPath, `lw set appkey ${settings.appKey}`)
        await window.lapTimer.serial.writeLine(
          masterPath,
          `lw provision otaa ${devEui.toUpperCase()}`
        )
      }

      await window.lapTimer.serial.writeLine(path, 'lw join')
      const joined = await waitForJoinOk(path)

      upsertDevice({
        deviceCode: device.deviceCode,
        appEui: settings.appEui,
        appKey: settings.appKey,
        devEui: devEui.toUpperCase(),
        uid64: devEui.toUpperCase(),
        joinIntervalMs: settings.joinIntervalMs,
        otaaConfigured: true,
        joined: joined
      })
      await persistDevices()

      if (!joined) {
        setError('Join started; auto-retry continues if interval > 0. Check Master is connected.')
      } else {
        onClose()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'OTAA setup failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} aria-hidden />
      <div className="detail-sheet" role="dialog" aria-label="OTAA setup">
        <div className="sheet-handle" />
        <h2>OTAA activation</h2>
        <p style={{ color: 'var(--text-muted)', margin: 0 }}>
          Configure credentials and join this end-device to the Master.
        </p>
        <label className="sheet-field-label" style={{ marginTop: 16 }}>
          AppEUI (16 hex)
          <input
            className="sheet-select"
            style={{ marginTop: 8 }}
            value={appEui}
            onChange={(e) => setAppEui(e.target.value.trim())}
            spellCheck={false}
          />
        </label>
        <label className="sheet-field-label">
          DevEUI (UID64)
          <input className="sheet-select" style={{ marginTop: 8 }} value={devEui} readOnly spellCheck={false} />
        </label>
        <label className="sheet-field-label">
          AppKey (32 hex)
          <input
            className="sheet-select"
            style={{ marginTop: 8 }}
            value={appKey}
            onChange={(e) => setAppKey(e.target.value.trim())}
            spellCheck={false}
          />
        </label>
        <label className="sheet-field-label">
          Join interval (ms, 0 = off)
          <input
            className="sheet-select"
            style={{ marginTop: 8 }}
            value={joinIntervalMs}
            onChange={(e) => setJoinIntervalMs(e.target.value)}
          />
        </label>
        {error && <p style={{ color: 'var(--danger)' }}>{error}</p>}
        <div className="sheet-actions">
          <button type="button" className="primary" onClick={() => void runSetup()} disabled={busy}>
            {busy ? 'Setting up…' : 'Activate OTAA'}
          </button>
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    </>
  )
}
