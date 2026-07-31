import type { AppSettings, Device } from '@/store/appStore'
import { normalizeAutoJoin, useAppStore } from '@/store/appStore'
import { useEffect, useState } from 'react'

type Props = {
  device: Device
  onClose: () => void
}

const AUTO_JOIN_HELP =
  'When on, the board retries Join automatically using LoRaWAN Ch.7 back-off (random 1–3 s per device + airtime limits). When off, join only on demand (lw join).'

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
  const [autoJoin, setAutoJoin] = useState<0 | 1>(
    normalizeAutoJoin(device.autoJoin ?? appSettings.autoJoin)
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const devEui = device.devEui ?? device.uid64 ?? ''

  useEffect(() => {
    setAppEui(device.appEui ?? appSettings.appEui)
    setAppKey(device.appKey ?? appSettings.appKey)
    setAutoJoin(normalizeAutoJoin(device.autoJoin ?? appSettings.autoJoin))
  }, [device, appSettings])

  const runSetup = async () => {
    if (!device.comPath || !connectedPaths.includes(device.comPath)) {
      setError('Serial not connected')
      return
    }
    if (appEui.length !== 16 || appKey.length !== 32 || devEui.length !== 16) {
      setError('AppEUI 16 hex, AppKey 32 hex, DevEUI required from board')
      return
    }

    setBusy(true)
    setError(null)
    const path = device.comPath
    const settings: AppSettings = {
      appEui: appEui.toUpperCase(),
      appKey: appKey.toUpperCase(),
      autoJoin,
      region: appSettings.region || 'AS923',
      ulChannel: appSettings.ulChannel ?? 0,
      dataRate: appSettings.dataRate ?? 5,
      txPower: appSettings.txPower ?? 0,
      nbTrans: appSettings.nbTrans ?? 1,
      linkCheckIntervalMs: appSettings.linkCheckIntervalMs ?? 5000
    }

    try {
      await saveAppSettings(settings)

      await window.lapTimer.serial.writeLine(path, `lw set appeui ${settings.appEui}`)
      await window.lapTimer.serial.writeLine(path, `lw set appkey ${settings.appKey}`)
      await window.lapTimer.serial.writeLine(path, `lw auto join ${settings.autoJoin}`)
      await window.lapTimer.serial.writeLine(
        path,
        `lw linkcheck ${settings.linkCheckIntervalMs}`
      )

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
        autoJoin: settings.autoJoin,
        otaaConfigured: true,
        joined: joined
      })
      await persistDevices()

      if (!joined) {
        setError(
          settings.autoJoin
            ? 'Join started; auto-join (Ch.7) continues. Check Master is connected.'
            : 'Join started; auto-join is off — retry with lw join if needed.'
        )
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
        <label
          className="sheet-field-label"
          style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}
        >
          <input
            type="checkbox"
            checked={autoJoin === 1}
            onChange={(e) => setAutoJoin(e.target.checked ? 1 : 0)}
          />
          Auto-join
        </label>
        <p style={{ color: 'var(--text-muted)', margin: '4px 0 0', fontSize: 13 }}>{AUTO_JOIN_HELP}</p>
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
