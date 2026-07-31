import type { AppSettings } from '@/store/appStore'
import { normalizeAutoJoin, useAppStore } from '@/store/appStore'
import { useEffect, useState } from 'react'

/** RP002-1.0.3 §2.1 Regional Parameter Common Names */
const REGIONAL_PARAMS: { id: string; label: string; implemented: boolean }[] = [
  { id: 'EU863-870', label: 'EU863-870', implemented: false },
  { id: 'US902-928', label: 'US902-928', implemented: false },
  { id: 'CN779-787', label: 'CN779-787', implemented: false },
  { id: 'EU433', label: 'EU433', implemented: false },
  { id: 'AU915-928', label: 'AU915-928', implemented: false },
  { id: 'CN470-510', label: 'CN470-510', implemented: false },
  { id: 'AS923', label: 'AS923', implemented: true },
  { id: 'KR920-923', label: 'KR920-923', implemented: false },
  { id: 'IN865-867', label: 'IN865-867', implemented: false },
  { id: 'RU864-870', label: 'RU864-870', implemented: false }
]

const AS923_CHANNELS: { index: number; label: string }[] = [
  { index: 0, label: '923.2 MHz' },
  { index: 1, label: '923.4 MHz' }
]

const AUTO_JOIN_HELP =
  'When on, the board retries Join automatically using LoRaWAN Ch.7 back-off (random 1–3 s per device + airtime limits). When off, join only on demand (lw join).'

export function SettingsView() {
  const appSettings = useAppStore((s) => s.appSettings)
  const loadAppSettings = useAppStore((s) => s.loadAppSettings)
  const saveAppSettings = useAppStore((s) => s.saveAppSettings)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const devices = useAppStore((s) => s.devices)

  const [appEui, setAppEui] = useState(appSettings.appEui)
  const [appKey, setAppKey] = useState(appSettings.appKey)
  const [autoJoin, setAutoJoin] = useState<0 | 1>(normalizeAutoJoin(appSettings.autoJoin))
  const [region, setRegion] = useState(appSettings.region || 'AS923')
  const [ulChannel, setUlChannel] = useState(appSettings.ulChannel ?? 0)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void loadAppSettings()
  }, [loadAppSettings])

  useEffect(() => {
    setAppEui(appSettings.appEui)
    setAppKey(appSettings.appKey)
    setAutoJoin(normalizeAutoJoin(appSettings.autoJoin))
    setRegion(appSettings.region || 'AS923')
    setUlChannel(appSettings.ulChannel ?? 0)
  }, [appSettings])

  const master = devices.find((d) => d.deviceCode === masterDeviceCode)

  const pushToMaster = async (settings: AppSettings) => {
    if (!master?.comPath || !connectedPaths.includes(master.comPath)) {
      return false
    }
    const path = master.comPath
    await window.lapTimer.serial.writeLine(path, `lw set appeui ${settings.appEui}`)
    await window.lapTimer.serial.writeLine(path, `lw set appkey ${settings.appKey}`)
    await window.lapTimer.serial.writeLine(path, `lw band ${settings.region}`)
    await window.lapTimer.serial.writeLine(path, 'lw set ul hop 0')
    await window.lapTimer.serial.writeLine(path, `lw set ul channel ${settings.ulChannel}`)
    return true
  }

  const onSave = async () => {
    if (appEui.length !== 16 || appKey.length !== 32) {
      alert('AppEUI must be 16 hex chars, AppKey 32 hex chars')
      return
    }
    if (region !== 'AS923') {
      alert('Only AS923 is implemented')
      return
    }
    if (ulChannel !== 0 && ulChannel !== 1) {
      alert('Select 923.2 MHz or 923.4 MHz')
      return
    }

    const prev = appSettings
    const radioChanged = prev.region !== region || prev.ulChannel !== ulChannel
    const credsChanged = prev.appEui !== appEui.toUpperCase() || prev.appKey !== appKey.toUpperCase()

    if (radioChanged || credsChanged) {
      const ok = window.confirm(
        radioChanged
          ? 'Region/frequency changed. Master must be retuned; already-joined devices should rejoin after Master updates. Push settings to the connected Master now?'
          : 'Network credentials changed. Push settings to the connected Master now?'
      )
      if (!ok) {
        setSaving(true)
        try {
          const settings: AppSettings = {
            appEui: appEui.toUpperCase(),
            appKey: appKey.toUpperCase(),
            autoJoin,
            region,
            ulChannel
          }
          await saveAppSettings(settings)
          alert('Saved on desktop only. Master was not updated — devices may be out of sync.')
        } finally {
          setSaving(false)
        }
        return
      }
    }

    setSaving(true)
    try {
      const settings: AppSettings = {
        appEui: appEui.toUpperCase(),
        appKey: appKey.toUpperCase(),
        autoJoin,
        region,
        ulChannel
      }
      await saveAppSettings(settings)
      const pushed = await pushToMaster(settings)
      if ((radioChanged || credsChanged) && !pushed) {
        alert('Saved on desktop, but Master is not connected — connect Master and save again to apply.')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ maxWidth: 560 }}>
      <h2 style={{ marginTop: 0 }}>Network settings</h2>
      <p style={{ color: 'var(--text-muted)', marginBottom: 24 }}>
        Shared OTAA credentials and private single-radio channel for the Master (NS). Saving pushes
        to the connected Master only; end-devices get the channel via LinkADR after join. Rejoin
        after changing frequency.
      </p>
      <label className="sheet-field-label">
        Regional Parameter (RP002-1.0.3 §2.1)
        <select
          className="sheet-select"
          style={{ marginTop: 8 }}
          value={region}
          onChange={(e) => setRegion(e.target.value)}
        >
          {REGIONAL_PARAMS.map((r) => (
            <option key={r.id} value={r.id} disabled={!r.implemented}>
              {r.implemented ? r.label : `${r.label} (not implemented)`}
            </option>
          ))}
        </select>
      </label>
      {region === 'AS923' ? (
        <fieldset style={{ border: 'none', padding: 0, margin: '0 0 16px' }}>
          <legend className="sheet-field-label" style={{ marginBottom: 8 }}>
            Operating frequency (single channel)
          </legend>
          {AS923_CHANNELS.map((ch) => (
            <label
              key={ch.index}
              style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}
            >
              <input
                type="radio"
                name="ulChannel"
                checked={ulChannel === ch.index}
                onChange={() => setUlChannel(ch.index)}
              />
              {ch.label}
            </label>
          ))}
        </fieldset>
      ) : null}
      <label className="sheet-field-label">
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
        Default auto-join
      </label>
      <p style={{ color: 'var(--text-muted)', margin: '4px 0 16px', fontSize: 13 }}>{AUTO_JOIN_HELP}</p>
      <button type="button" className="primary" onClick={() => void onSave()} disabled={saving}>
        {saving ? 'Saving…' : 'Save settings'}
      </button>
    </div>
  )
}
