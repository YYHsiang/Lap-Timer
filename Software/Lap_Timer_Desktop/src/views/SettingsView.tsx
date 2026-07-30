import type { AppSettings } from '@/store/appStore'
import { useAppStore } from '@/store/appStore'
import { useEffect, useState } from 'react'

export function SettingsView() {
  const appSettings = useAppStore((s) => s.appSettings)
  const loadAppSettings = useAppStore((s) => s.loadAppSettings)
  const saveAppSettings = useAppStore((s) => s.saveAppSettings)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const devices = useAppStore((s) => s.devices)

  const [appEui, setAppEui] = useState(appSettings.appEui)
  const [appKey, setAppKey] = useState(appSettings.appKey)
  const [joinIntervalMs, setJoinIntervalMs] = useState(String(appSettings.joinIntervalMs))
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void loadAppSettings()
  }, [loadAppSettings])

  useEffect(() => {
    setAppEui(appSettings.appEui)
    setAppKey(appSettings.appKey)
    setJoinIntervalMs(String(appSettings.joinIntervalMs))
  }, [appSettings])

  const master = devices.find((d) => d.deviceCode === masterDeviceCode)

  const pushToMaster = async (settings: AppSettings) => {
    if (!master?.comPath || !connectedPaths.includes(master.comPath)) {
      return
    }
    const path = master.comPath
    await window.lapTimer.serial.writeLine(path, `lw set appeui ${settings.appEui}`)
    await window.lapTimer.serial.writeLine(path, `lw set appkey ${settings.appKey}`)
  }

  const onSave = async () => {
    const interval = Number(joinIntervalMs)
    if (appEui.length !== 16 || appKey.length !== 32 || Number.isNaN(interval) || interval < 0) {
      alert('AppEUI must be 16 hex chars, AppKey 32 hex chars, join interval >= 0')
      return
    }
    setSaving(true)
    try {
      const settings: AppSettings = {
        appEui: appEui.toUpperCase(),
        appKey: appKey.toUpperCase(),
        joinIntervalMs: interval
      }
      await saveAppSettings(settings)
      await pushToMaster(settings)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ maxWidth: 560 }}>
      <h2 style={{ marginTop: 0 }}>Network settings</h2>
      <p style={{ color: 'var(--text-muted)', marginBottom: 24 }}>
        Shared OTAA credentials for Master and all end-devices. Saving pushes AppEUI and AppKey to
        the connected Master when available.
      </p>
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
      <label className="sheet-field-label">
        Default join interval (ms)
        <input
          className="sheet-select"
          style={{ marginTop: 8 }}
          value={joinIntervalMs}
          onChange={(e) => setJoinIntervalMs(e.target.value)}
        />
      </label>
      <button type="button" className="primary" onClick={() => void onSave()} disabled={saving}>
        {saving ? 'Saving…' : 'Save settings'}
      </button>
    </div>
  )
}
