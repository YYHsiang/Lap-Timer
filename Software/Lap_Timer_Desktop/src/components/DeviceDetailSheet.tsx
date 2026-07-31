import type { Device, NdjsonEvent } from '@/store/appStore'
import {
  deriveLoraConnected,
  deriveSerialConnected,
  displayDeviceTitle,
  formatDeviceCodeForDisplay,
  isSyntheticDeviceCode
} from '@/store/appStore'

type Props = {
  device: Device
  connectedPaths: string[]
  events: NdjsonEvent[]
  onClose: () => void
  onLinkCheck: () => void
  onOtaa: () => void
  onReset: () => void
  onSettings: () => void
  onToggleSerial: () => void
  onDelete: () => void
  commandsEnabled: boolean
  linkCheckEnabled?: boolean
}

export function DeviceDetailSheet({
  device,
  connectedPaths,
  events,
  onClose,
  onLinkCheck,
  onOtaa,
  onReset,
  onSettings,
  onToggleSerial,
  onDelete,
  commandsEnabled,
  linkCheckEnabled = commandsEnabled
}: Props) {
  const serialOn = deriveSerialConnected(device, connectedPaths)
  const loraOn = deriveLoraConnected(device)
  const isSlave = device.role === 'slave'
  const isMaster = device.role === 'master'
  const filtered = events
    .filter((e) => String(e.device_code ?? '') === device.deviceCode || !e.device_code)
    .slice(-12)
    .reverse()

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} aria-hidden />
      <div className="detail-sheet" role="dialog" aria-label="Device detail">
        <div className="sheet-handle" />
        <h2>{displayDeviceTitle(device)}</h2>
        <p style={{ color: 'var(--text-muted)', margin: 0 }}>
          {device.status === 'error'
            ? device.probeError ?? 'Not a Teensy / no response'
            : `${device.role ?? 'unknown'} · ${device.lastTs ?? '—'}`}
        </p>
        <p style={{ color: 'var(--text-muted)', marginTop: 8, fontFamily: 'var(--mono)' }}>
          {device.status === 'ready' && !isSyntheticDeviceCode(device.deviceCode)
            ? `Device code ${formatDeviceCodeForDisplay(device.deviceCode)}`
            : 'No device code yet'}
          {device.comPath ? ` · ${device.comPath}` : ''}
        </p>
        <div className="status-pills" style={{ marginTop: 16 }}>
          {device.status === 'error' && <span className="status-pill error">Error</span>}
          {serialOn && <span className="status-pill serial">Serial</span>}
          {loraOn && <span className="status-pill lora">LoRa</span>}
          {!serialOn && !loraOn && device.status !== 'error' && (
            <span className="status-pill offline">Offline</span>
          )}
        </div>
        {device.status === 'ready' && isMaster && (
          <p style={{ marginTop: 20, fontSize: '1.25rem' }}>
            GW RSSI {device.lastRssi != null ? `${device.lastRssi} dBm` : '—'}
            {device.lastSnr != null ? ` · SNR ${device.lastSnr.toFixed(1)} dB` : ''}
          </p>
        )}
        {device.status === 'ready' && isSlave && (
          <p style={{ marginTop: 20, fontSize: '1.25rem' }}>
            ED RSSI {device.lastEdRssi != null ? `${device.lastEdRssi} dBm` : '—'}
            {device.lastEdSnr != null ? ` · SNR ${device.lastEdSnr.toFixed(1)} dB` : ''}
            {device.probeLost != null ? ` · lost ${device.probeLost}` : ''}
            {device.lastProbeSeq != null ? ` · seq ${device.lastProbeSeq}` : ''}
          </p>
        )}
        {device.status === 'ready' &&
          isSlave &&
          device.lastProbeSeq != null &&
          device.lastEdRssi == null && (
            <p style={{ marginTop: 8, color: 'var(--text-muted)', fontSize: '0.9rem' }}>
              UL probes seen; ED RSSI/SNR appear after a successful LinkCheckAns on the next probe.
            </p>
          )}
        {device.status === 'ready' && isSlave && !device.joined && (
          <p style={{ marginTop: 12, color: 'var(--text-muted)', fontSize: '0.9rem' }}>
            LinkCheck requires OTAA join. Use OTAA activation first.
          </p>
        )}
        {device.status === 'ready' && device.otaaConfigured && isSlave && (
          <div style={{ marginTop: 16, fontFamily: 'var(--mono)', fontSize: '0.85rem' }}>
            <div>AppEUI {device.appEui ?? '—'}</div>
            <div>DevEUI {device.devEui ?? device.uid64 ?? '—'}</div>
            <div>DevAddr {device.devAddr != null ? device.devAddr.toString(16).toUpperCase() : '—'}</div>
            <div>Joined {device.joined ? 'yes' : 'no'}</div>
            {device.autoJoin != null && (
              <div>Auto-join {device.autoJoin ? 'on' : 'off'}</div>
            )}
          </div>
        )}
        <div className="sheet-actions">
          {device.status === 'ready' && (
            <button type="button" className="secondary icon-button" onClick={onToggleSerial}>
              <span className="icon-wrap" aria-hidden>
                {serialOn ? (
                  <svg viewBox="0 0 24 24" focusable="false">
                    <path
                      d="M7 3h10v4h2a2 2 0 0 1 2 2v7h-4v5H7v-5H3V9a2 2 0 0 1 2-2h2V3Zm2 2v2h6V5H9Zm-4 4v5h14V9H5Zm4 7v3h6v-3H9Zm8-6h-2v2h2v-2Zm-8 0H7v2h2v-2Z"
                      fill="currentColor"
                    />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" focusable="false">
                    <path
                      d="M7 3h10v4h2a2 2 0 0 1 2 2v7h-4v5H7v-5H3V9a2 2 0 0 1 2-2h2V3Zm2 2v2h6V5H9Zm-4 4v5h14V9H5Zm4 7v3h6v-3H9Zm3-10 4 3h-3v4h-2v-4H8l4-3Z"
                      fill="currentColor"
                    />
                  </svg>
                )}
              </span>
              {serialOn ? 'Disconnect' : 'Reconnect'}
            </button>
          )}
          {device.status === 'ready' && isSlave && (
            <button type="button" className="secondary" onClick={onOtaa} disabled={!commandsEnabled}>
              OTAA
            </button>
          )}
          {device.status === 'ready' && isSlave && (
            <button type="button" className="secondary" onClick={onLinkCheck} disabled={!linkCheckEnabled}>
              LinkCheck 5s
            </button>
          )}
          {device.status === 'ready' && (
            <button type="button" className="secondary" onClick={onSettings} disabled={!commandsEnabled}>
              Settings
            </button>
          )}
          {device.status === 'ready' && (
            <button type="button" className="secondary" onClick={onReset} disabled={!commandsEnabled}>
              Reset
            </button>
          )}
          <button type="button" className="secondary danger icon-button" onClick={onDelete}>
            <span className="icon-wrap" aria-hidden>
              <svg viewBox="0 0 24 24" focusable="false">
                <path
                  d="M9 3h6l1 2h4v2H4V5h4l1-2Zm-2 6h2v8H7V9Zm4 0h2v8h-2V9Zm4 0h2v8h-2V9ZM6 7h12l-1 13a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L6 7Z"
                  fill="currentColor"
                />
              </svg>
            </span>
            Delete
          </button>
          <button type="button" className="ghost" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="event-list">
          {filtered.length === 0 ? (
            <div>No recent events</div>
          ) : (
            filtered.map((e, i) => (
              <div key={i}>
                {String(e.ts ?? '')} {String(e.evt ?? '')}{' '}
                {e.rssi != null ? `rssi=${String(e.rssi)}` : ''}
              </div>
            ))
          )}
        </div>
      </div>
    </>
  )
}
