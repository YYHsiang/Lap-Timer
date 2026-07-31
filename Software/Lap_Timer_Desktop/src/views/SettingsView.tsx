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

/** RP002-1.0.3 §2.10.3 AS923 Data Rate encoding (required DR0–DR5) */
const AS923_DATA_RATES: { dr: number; label: string }[] = [
  { dr: 0, label: 'DR0 — SF12 / 125 kHz (~250 bps)' },
  { dr: 1, label: 'DR1 — SF11 / 125 kHz (~440 bps)' },
  { dr: 2, label: 'DR2 — SF10 / 125 kHz (~980 bps)' },
  { dr: 3, label: 'DR3 — SF9 / 125 kHz (~1760 bps)' },
  { dr: 4, label: 'DR4 — SF8 / 125 kHz (~3125 bps)' },
  { dr: 5, label: 'DR5 — SF7 / 125 kHz (~5470 bps)' }
]

/** RP002-1.0.3 §2.10.3 AS923 End-point Output Power (Max EIRP = 16 dBm) */
const AS923_TX_POWERS: { index: number; label: string }[] = [
  { index: 0, label: 'TXPower 0 — Max EIRP (16 dBm)' },
  { index: 1, label: 'TXPower 1 — Max EIRP − 2 dB (14 dBm)' },
  { index: 2, label: 'TXPower 2 — Max EIRP − 4 dB (12 dBm)' },
  { index: 3, label: 'TXPower 3 — Max EIRP − 6 dB (10 dBm)' },
  { index: 4, label: 'TXPower 4 — Max EIRP − 8 dB (8 dBm)' },
  { index: 5, label: 'TXPower 5 — Max EIRP − 10 dB (6 dBm)' },
  { index: 6, label: 'TXPower 6 — Max EIRP − 12 dB (4 dBm)' },
  { index: 7, label: 'TXPower 7 — Max EIRP − 14 dB (2 dBm)' }
]

const AUTO_JOIN_HELP =
  'When on, the board retries Join automatically using LoRaWAN Ch.7 back-off (random 1–3 s per device + airtime limits). When off, join only on demand (lw join).'

const LINKCHECK_HELP = 'Slave probe period when joined; 0 disables.'

const NBTRANS_HELP = 'Uplink repetitions requested via LinkADR (1 = no extra repeats).'

type SettingsCategory = 'general' | 'region' | 'radio' | 'otaa'

const CATEGORIES: { id: SettingsCategory; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'region', label: 'Region' },
  { id: 'radio', label: 'Radio' },
  { id: 'otaa', label: 'OTAA' }
]

function clampDataRate(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0 || n > 5) {
    return 5
  }
  return Math.floor(n)
}

function clampTxPower(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0 || n > 7) {
    return 0
  }
  return Math.floor(n)
}

function clampNbTrans(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 1 || n > 15) {
    return 1
  }
  return Math.floor(n)
}

function clampLinkCheck(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0) {
    return 5000
  }
  return Math.floor(n)
}

export function SettingsView() {
  const appSettings = useAppStore((s) => s.appSettings)
  const loadAppSettings = useAppStore((s) => s.loadAppSettings)
  const saveAppSettings = useAppStore((s) => s.saveAppSettings)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const devices = useAppStore((s) => s.devices)

  const [category, setCategory] = useState<SettingsCategory>('general')
  const [appEui, setAppEui] = useState(appSettings.appEui)
  const [appKey, setAppKey] = useState(appSettings.appKey)
  const [autoJoin, setAutoJoin] = useState<0 | 1>(normalizeAutoJoin(appSettings.autoJoin))
  const [region, setRegion] = useState(appSettings.region || 'AS923')
  const [ulChannel, setUlChannel] = useState(appSettings.ulChannel ?? 0)
  const [dataRate, setDataRate] = useState(clampDataRate(appSettings.dataRate))
  const [txPower, setTxPower] = useState(clampTxPower(appSettings.txPower))
  const [nbTrans, setNbTrans] = useState(clampNbTrans(appSettings.nbTrans))
  const [linkCheckIntervalMs, setLinkCheckIntervalMs] = useState(
    clampLinkCheck(appSettings.linkCheckIntervalMs)
  )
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
    setDataRate(clampDataRate(appSettings.dataRate))
    setTxPower(clampTxPower(appSettings.txPower))
    setNbTrans(clampNbTrans(appSettings.nbTrans))
    setLinkCheckIntervalMs(clampLinkCheck(appSettings.linkCheckIntervalMs))
  }, [appSettings])

  const master = devices.find((d) => d.deviceCode === masterDeviceCode)

  const buildSettings = (): AppSettings => ({
    appEui: appEui.toUpperCase(),
    appKey: appKey.toUpperCase(),
    autoJoin,
    region,
    ulChannel,
    dataRate,
    txPower,
    nbTrans,
    linkCheckIntervalMs
  })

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
    await window.lapTimer.serial.writeLine(path, `lw set dr ${settings.dataRate}`)
    await window.lapTimer.serial.writeLine(path, `lw set txpower ${settings.txPower}`)
    await window.lapTimer.serial.writeLine(path, `lw set nbtrans ${settings.nbTrans}`)
    await window.lapTimer.serial.writeLine(path, `lw linkcheck ${settings.linkCheckIntervalMs}`)
    return true
  }

  const pushLinkCheckToSlaves = async (intervalMs: number) => {
    const slaves = devices.filter(
      (d) =>
        d.role === 'slave' &&
        d.comPath &&
        connectedPaths.includes(d.comPath) &&
        d.deviceCode !== masterDeviceCode
    )
    for (const slave of slaves) {
      if (slave.comPath) {
        await window.lapTimer.serial.writeLine(slave.comPath, `lw linkcheck ${intervalMs}`)
      }
    }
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
    if (dataRate < 0 || dataRate > 5) {
      alert('Data rate must be DR0–DR5')
      return
    }
    if (txPower < 0 || txPower > 7) {
      alert('TXPower must be 0–7')
      return
    }
    if (nbTrans < 1 || nbTrans > 15) {
      alert('NbTrans must be 1–15')
      return
    }
    if (linkCheckIntervalMs < 0) {
      alert('LinkCheck interval must be ≥ 0')
      return
    }

    const prev = appSettings
    const radioChanged =
      prev.region !== region ||
      prev.ulChannel !== ulChannel ||
      clampDataRate(prev.dataRate) !== dataRate ||
      clampTxPower(prev.txPower) !== txPower ||
      clampNbTrans(prev.nbTrans) !== nbTrans
    const credsChanged = prev.appEui !== appEui.toUpperCase() || prev.appKey !== appKey.toUpperCase()

    if (radioChanged || credsChanged) {
      const ok = window.confirm(
        radioChanged
          ? 'Radio / region settings changed. Master retunes and re-sends LinkADR; already-joined devices should rejoin or wait for ADR. Push to the connected Master now?'
          : 'Network credentials changed. Push settings to the connected Master now?'
      )
      if (!ok) {
        setSaving(true)
        try {
          const settings = buildSettings()
          await saveAppSettings(settings)
          alert('Saved on desktop only. Devices were not updated — they may be out of sync.')
        } finally {
          setSaving(false)
        }
        return
      }
    }

    setSaving(true)
    try {
      const settings = buildSettings()
      await saveAppSettings(settings)
      const pushed = await pushToMaster(settings)
      await pushLinkCheckToSlaves(settings.linkCheckIntervalMs)
      if ((radioChanged || credsChanged) && !pushed) {
        alert('Saved on desktop, but Master is not connected — connect Master and save again to apply.')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="Settings categories">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            className={`settings-nav-item${category === c.id ? ' active' : ''}`}
            onClick={() => setCategory(c.id)}
          >
            {c.label}
          </button>
        ))}
      </nav>
      <div className="settings-panel">
        <h2 style={{ marginTop: 0 }}>Settings</h2>
        <p style={{ color: 'var(--text-muted)', marginBottom: 24 }}>
          Shared network defaults for Master and end-devices. Saving pushes radio/OTAA settings to
          the connected Master; LinkCheck is also pushed to connected slaves.
        </p>

        {category === 'general' ? (
          <section className="settings-section">
            <h3>General</h3>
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
            <p style={{ color: 'var(--text-muted)', margin: '4px 0 16px', fontSize: 13 }}>
              {AUTO_JOIN_HELP}
            </p>
            <label className="sheet-field-label">
              Default LinkCheck interval (ms)
              <input
                className="sheet-select"
                style={{ marginTop: 8 }}
                type="number"
                min={0}
                step={1000}
                value={linkCheckIntervalMs}
                onChange={(e) => setLinkCheckIntervalMs(clampLinkCheck(e.target.value))}
              />
            </label>
            <p style={{ color: 'var(--text-muted)', margin: '4px 0 16px', fontSize: 13 }}>
              {LINKCHECK_HELP}
            </p>
          </section>
        ) : null}

        {category === 'region' ? (
          <section className="settings-section">
            <h3>Region</h3>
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
          </section>
        ) : null}

        {category === 'radio' ? (
          <section className="settings-section">
            <h3>Radio</h3>
            <p style={{ color: 'var(--text-muted)', margin: '0 0 16px', fontSize: 13 }}>
              AS923 Data Rate and End-point Output Power encoding (RP002-1.0.3 §2.10.3). Applied to
              end-devices via LinkADR after join.
            </p>
            <label className="sheet-field-label">
              Data Rate
              <select
                className="sheet-select"
                style={{ marginTop: 8 }}
                value={dataRate}
                onChange={(e) => setDataRate(clampDataRate(e.target.value))}
              >
                {AS923_DATA_RATES.map((r) => (
                  <option key={r.dr} value={r.dr}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="sheet-field-label">
              End-point Output Power
              <select
                className="sheet-select"
                style={{ marginTop: 8 }}
                value={txPower}
                onChange={(e) => setTxPower(clampTxPower(e.target.value))}
              >
                {AS923_TX_POWERS.map((p) => (
                  <option key={p.index} value={p.index}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="sheet-field-label">
              NbTrans
              <input
                className="sheet-select"
                style={{ marginTop: 8 }}
                type="number"
                min={1}
                max={15}
                value={nbTrans}
                onChange={(e) => setNbTrans(clampNbTrans(e.target.value))}
              />
            </label>
            <p style={{ color: 'var(--text-muted)', margin: '4px 0 16px', fontSize: 13 }}>
              {NBTRANS_HELP}
            </p>
          </section>
        ) : null}

        {category === 'otaa' ? (
          <section className="settings-section">
            <h3>OTAA</h3>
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
          </section>
        ) : null}

        <button type="button" className="primary" onClick={() => void onSave()} disabled={saving}>
          {saving ? 'Saving…' : 'Save settings'}
        </button>
      </div>
    </div>
  )
}
