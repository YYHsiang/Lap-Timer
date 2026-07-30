import type { Device } from '@/store/appStore'
import {
  deriveLoraConnected,
  deriveSerialConnected,
  displayDeviceTitle
} from '@/store/appStore'

type Props = {
  device: Device
  connectedPaths: string[]
  selected: boolean
  onClick: () => void
}

export function DeviceCard({ device, connectedPaths, selected, onClick }: Props) {
  const serialOn = deriveSerialConnected(device, connectedPaths)
  const loraOn = deriveLoraConnected(device)
  const statusClass =
    device.status === 'error'
      ? ' error'
      : device.status === 'needs_init' || device.status === 'probing'
        ? ' needs-init'
        : ''

  return (
    <div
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
        {device.status === 'probing' && <span className="status-pill offline">Probing</span>}
        {device.status === 'ready' && serialOn && <span className="status-pill serial">Serial</span>}
        {device.status === 'ready' && loraOn && <span className="status-pill lora">LoRa</span>}
        {device.status === 'ready' && !serialOn && !loraOn && (
          <span className="status-pill offline">Offline</span>
        )}
      </div>
    </div>
  )
}
