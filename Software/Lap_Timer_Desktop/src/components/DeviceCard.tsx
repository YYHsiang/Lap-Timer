import type { Device } from '@/store/appStore'
import {
  deriveLoraConnected,
  deriveSerialConnected,
  shortDeviceCode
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

  return (
    <div
      className={`device-card${selected ? ' selected' : ''}`}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === 'Enter' && onClick()}
    >
      <div className="device-id">{shortDeviceCode(device.deviceCode)}</div>
      <div className="rssi">
        {device.lastRssi != null ? `${device.lastRssi.toFixed(0)} dBm` : '—'}
      </div>
      <div className="caption">
        {device.role ?? 'unknown'} · {device.lastEvt ?? 'no events'} · {device.comPath ?? 'no USB'}
      </div>
      <div className="status-pills">
        {serialOn && <span className="status-pill serial">Serial</span>}
        {loraOn && <span className="status-pill lora">LoRa</span>}
        {!serialOn && !loraOn && <span className="status-pill offline">Offline</span>}
      </div>
    </div>
  )
}
