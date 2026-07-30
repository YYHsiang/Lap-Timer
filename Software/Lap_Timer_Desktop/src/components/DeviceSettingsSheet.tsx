import type { Device } from '@/store/appStore'
import { useAppStore } from '@/store/appStore'
import { useEffect, useState } from 'react'

type Props = {
  device: Device
  onClose: () => void
}

type SettingsPayload = Record<string, unknown>

function strVal(obj: SettingsPayload, key: string): string {
  const v = obj[key]
  if (typeof v === 'string') {
    return v
  }
  if (typeof v === 'number' || typeof v === 'boolean') {
    return String(v)
  }
  return '—'
}

async function querySettings(comPath: string, timeoutMs = 3000): Promise<SettingsPayload> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      unsub()
      reject(new Error('Timed out waiting for settings'))
    }, timeoutMs)
    const unsub = window.lapTimer.serial.onLine((evt) => {
      if (String(evt.comPath ?? '') !== comPath) {
        return
      }
      if (evt.evt === 'settings') {
        clearTimeout(timer)
        unsub()
        resolve(evt as SettingsPayload)
      }
    })
    void window.lapTimer.serial.writeLine(comPath, 'settings')
  })
}

export function DeviceSettingsSheet({ device, onClose }: Props) {
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const [data, setData] = useState<SettingsPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!device.comPath || !connectedPaths.includes(device.comPath)) {
      setError('Serial not connected')
      setLoading(false)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const payload = await querySettings(device.comPath!)
        if (!cancelled) {
          setData(payload)
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load settings')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [device.comPath, connectedPaths])

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} aria-hidden />
      <div className="detail-sheet" role="dialog" aria-label="Device settings">
        <div className="sheet-handle" />
        <h2>SD settings</h2>
        <p style={{ color: 'var(--text-muted)', margin: 0 }}>
          Read-only snapshot from {device.comPath ?? 'device'}
        </p>
        {loading && <p style={{ marginTop: 16 }}>Loading…</p>}
        {error && <p style={{ marginTop: 16, color: 'var(--danger)' }}>{error}</p>}
        {data && (
          <div
            style={{
              marginTop: 16,
              fontFamily: 'var(--mono)',
              fontSize: '0.85rem',
              lineHeight: 1.6
            }}
          >
            <div style={{ marginBottom: 12 }}>
              <strong>Identity</strong>
              <div>role {strVal(data, 'role')}</div>
              <div>uid64 {strVal(data, 'uid64')}</div>
              <div>device_code {strVal(data, 'device_code')}</div>
              <div>initialized {strVal(data, 'initialized')}</div>
            </div>
            <div style={{ marginBottom: 12 }}>
              <strong>LoRaWAN</strong>
              <div>lw_band {strVal(data, 'lw_band')}</div>
              <div>lw_join_eui {strVal(data, 'lw_join_eui')}</div>
              <div>lw_dev_eui {strVal(data, 'lw_dev_eui')}</div>
              <div>lw_app_key {strVal(data, 'lw_app_key')}</div>
              <div>lw_nwk_skey {strVal(data, 'lw_nwk_skey')}</div>
              <div>lw_app_skey {strVal(data, 'lw_app_skey')}</div>
              <div>lw_dev_addr {strVal(data, 'lw_dev_addr')}</div>
            </div>
            <div style={{ marginBottom: 12 }}>
              <strong>Counters</strong>
              <div>lw_fcnt_up {strVal(data, 'lw_fcnt_up')}</div>
              <div>lw_fcnt_down {strVal(data, 'lw_fcnt_down')}</div>
            </div>
            <div>
              <strong>Intervals / uplink</strong>
              <div>lw_linkcheck_interval_ms {strVal(data, 'lw_linkcheck_interval_ms')}</div>
              <div>lw_join_interval_ms {strVal(data, 'lw_join_interval_ms')}</div>
              <div>lw_ul_hop {strVal(data, 'lw_ul_hop')}</div>
              <div>lw_ul_channel {strVal(data, 'lw_ul_channel')}</div>
            </div>
          </div>
        )}
        <div className="sheet-actions">
          <button type="button" className="ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </>
  )
}
