import { useEffect, useRef } from 'react'
import type { Device } from '@/store/appStore'
import {
  deriveLoraConnected,
  deriveSerialConnected,
  displayDeviceTitle,
  useAppStore
} from '@/store/appStore'

const FLASH_FRESH_MS = 900
const FLASH_CLASSES = ['flash-serial', 'flash-lora', 'flash-error'] as const

type Props = {
  device: Device
  connectedPaths: string[]
  selected: boolean
  onClick: () => void
}

export function DeviceCard({ device, connectedPaths, selected, onClick }: Props) {
  const cardRef = useRef<HTMLDivElement>(null)
  const linkIntervalMs = useAppStore((s) => s.appSettings.linkCheckIntervalMs)
  const serialOn = deriveSerialConnected(device, connectedPaths)
  const loraOn = deriveLoraConnected(device, Date.now(), linkIntervalMs)
  const statusClass =
    device.status === 'error'
      ? ' error'
      : device.status === 'needs_init' || device.status === 'probing'
        ? ' needs-init'
        : ''

  useEffect(() => {
    const el = cardRef.current
    if (!el || device.lastActivityAtMs == null || !device.lastActivityKind) {
      return
    }
    if (Date.now() - device.lastActivityAtMs > FLASH_FRESH_MS) {
      return
    }

    const cls = `flash-${device.lastActivityKind}`
    for (const c of FLASH_CLASSES) {
      el.classList.remove(c)
    }
    void el.offsetWidth
    el.classList.add(cls)

    const clear = window.setTimeout(() => {
      el.classList.remove(cls)
    }, 750)

    return () => {
      window.clearTimeout(clear)
    }
  }, [device.lastActivityAtMs, device.lastActivityKind])

  return (
    <div
      ref={cardRef}
      className={`device-card${selected ? ' selected' : ''}${statusClass}`}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === 'Enter' && onClick()}
    >
      <div className="device-id">{displayDeviceTitle(device)}</div>

      {device.status === 'error' ? (
        <div className="rssi error-text">{device.probeError ?? 'Not a Teensy / no response'}</div>
      ) : device.status === 'needs_init' ? (
        <div className="rssi">Needs initialize</div>
      ) : device.status === 'probing' ? (
        <div className="rssi">Probing…</div>
      ) : (
        <div className="rssi">
          {device.role === 'slave'
            ? device.lastEdRssi != null
              ? `${device.lastEdRssi.toFixed(0)} dBm`
              : '—'
            : device.lastRssi != null
              ? `${device.lastRssi.toFixed(0)} dBm`
              : '—'}
          {device.role === 'slave'
            ? device.lastEdSnr != null
              ? ` · ${device.lastEdSnr.toFixed(1)} dB`
              : ''
            : device.lastSnr != null
              ? ` · ${device.lastSnr.toFixed(1)} dB`
              : ''}
        </div>
      )}

      <div className="caption">
        {device.status === 'ready'
          ? `${device.role ?? 'unknown'} · ${device.lastEvt ?? 'no events'} · ${device.comPath ?? 'no USB'}`
          : device.comPath ?? 'no USB'}
      </div>

      <div className="status-pills">
        {device.status === 'error' && <span className="status-pill error">Error</span>}
        {device.status === 'needs_init' && <span className="status-pill needs-init">New</span>}
        {device.status === 'probing' && <span className="status-pill needs-init">Probing</span>}
        {serialOn && <span className="status-pill serial">Serial</span>}
        {loraOn && <span className="status-pill lora">LoRa</span>}
        {!serialOn && !loraOn && device.status !== 'error' && (
          <span className="status-pill offline">Offline</span>
        )}
      </div>
    </div>
  )
}
