import { useEffect, useMemo, useState } from 'react'
import type { Device, NdjsonEvent } from '@/store/appStore'
import {
  deriveLoraConnected,
  deriveSerialConnected,
  displayDeviceTitle,
  formatDeviceCodeForDisplay,
  isSyntheticDeviceCode,
  useAppStore
} from '@/store/appStore'
import { queryStatus, type BoardStatus } from '@/lib/serialQuery'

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

type IconState = 'ok' | 'pending' | 'fail' | 'idle'

type PipelineIcon = {
  id: 'sd' | 'init' | 'radio' | 'session' | 'link' | 'drift'
  label: string
  state: IconState
  title: string
}

function hintLabel(hint: string | undefined): string {
  switch (hint) {
    case 'sd_unavailable':
      return 'SD card unavailable'
    case 'run_init_master_or_slave':
      return 'Run init master|slave'
    case 'radio_init_failed_retrying':
      return 'Radio init failed — retrying'
    case 'sx1262_chip_not_found_check_spi_wiring':
      return 'SX1262 not found — check SPI/wiring'
    case 'waiting_otaa_or_enable_auto_join':
      return 'Waiting for OTAA join'
    case 'auto_join_off':
      return 'Auto-join off — join manually'
    case 'joined_no_linkcheck_yet':
      return 'Joined — waiting for LinkCheck'
    case 'gw_not_listening':
      return 'Gateway not listening'
    case 'ready':
      return 'Ready'
    default:
      return hint ?? ''
  }
}

function buildPipeline(status: BoardStatus | null, serialOn: boolean, role?: string): PipelineIcon[] {
  const isMaster = (status?.role ?? role) === 'master'
  const isSlave = (status?.role ?? role) === 'slave'

  const sdOk = Boolean(status?.sdOk)
  const sdFail = status != null && !status.sdOk
  const initOk = Boolean(status?.initialized)
  const initFail = status != null && status.sdOk && !status.initialized
  const gatesOk = sdOk && initOk
  const radioOk = Boolean(status?.radioOk)
  const sessionOk = isMaster ? Boolean(status?.listening) : Boolean(status?.joined)
  const linkOk = Boolean(status?.linkOk)
  const autoJoinOn = (status?.autoJoin ?? 1) !== 0

  let activePending: PipelineIcon['id'] | null = null
  if (status != null && serialOn) {
    if (!gatesOk) {
      activePending = null // hard fail, not pending
    } else if (!radioOk) {
      activePending = 'radio'
    } else if (isSlave && !sessionOk && autoJoinOn) {
      activePending = 'session'
    } else if (isSlave && sessionOk && !linkOk) {
      activePending = 'link'
    } else if (isMaster && radioOk && !sessionOk) {
      activePending = 'session'
    } else if (isMaster && sessionOk && !linkOk) {
      activePending = 'link'
    }
  }

  const stateFor = (id: PipelineIcon['id'], ok: boolean, fail: boolean): IconState => {
    if (ok) {
      return 'ok'
    }
    if (activePending === id) {
      return 'pending'
    }
    if (fail) {
      return 'fail'
    }
    return 'idle'
  }

  const sdState: IconState = sdOk ? 'ok' : sdFail ? 'fail' : 'idle'

  const initState: IconState = !sdOk
    ? 'idle'
    : initOk
      ? 'ok'
      : initFail
        ? 'fail'
        : 'idle'

  const radioState = !gatesOk
    ? 'idle'
    : stateFor('radio', radioOk, status != null && !radioOk && !serialOn)

  const sessionUnlocked = gatesOk && radioOk
  const sessionState = !sessionUnlocked
    ? 'idle'
    : stateFor(
        'session',
        sessionOk,
        isSlave && !sessionOk && !autoJoinOn
      )

  const linkUnlocked = sessionUnlocked && sessionOk
  const linkState = !linkUnlocked ? 'idle' : stateFor('link', linkOk, false)

  const driftKnown = status != null && status.driftValid != null
  const driftOk = Boolean(status?.driftValid)
  const driftRate = status?.driftRate1000
  const driftState: IconState =
    !serialOn || status == null
      ? 'idle'
      : driftOk
        ? 'ok'
        : driftKnown
          ? 'idle'
          : 'idle'
  const driftTitle = !serialOn
    ? 'Connect serial to query drift'
    : driftOk
      ? `Drift on SD${driftRate != null ? ` (${(driftRate / 1000).toFixed(3)} µs/s)` : ''}`
      : 'No drift compensation on SD'

  return [
    {
      id: 'sd',
      label: 'SD',
      state: sdState,
      title: sdOk ? 'SD ready' : 'SD unavailable'
    },
    {
      id: 'init',
      label: 'Init',
      state: initState,
      title: initOk ? 'Initialized' : 'Not initialized'
    },
    {
      id: 'radio',
      label: 'Radio',
      state: radioState,
      title: radioOk ? 'Radio ready' : 'Radio not ready'
    },
    {
      id: 'session',
      label: isMaster ? 'GW' : 'Join',
      state: sessionState,
      title: isMaster
        ? sessionOk
          ? 'Gateway listening'
          : 'Gateway not listening'
        : sessionOk
          ? 'Joined'
          : autoJoinOn
            ? 'Waiting for join'
            : 'Not joined'
    },
    {
      id: 'link',
      label: 'Link',
      state: linkState,
      title: linkOk ? 'Link OK' : 'No link yet'
    },
    {
      id: 'drift',
      label: 'Drift',
      state: driftState,
      title: driftTitle
    }
  ]
}

function PipelineSvg({ id }: { id: PipelineIcon['id'] }) {
  if (id === 'sd') {
    return (
      <svg viewBox="0 0 24 24" focusable="false">
        <path
          d="M6 2h9l3 3v17H6V2Zm2 2v16h10V6.4L14.6 4H8Zm2 3h2v2h-2V7Zm0 4h2v2h-2v-2Zm0 4h2v2h-2v-2Z"
          fill="currentColor"
        />
      </svg>
    )
  }
  if (id === 'init') {
    return (
      <svg viewBox="0 0 24 24" focusable="false">
        <path
          d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm1 14h-2v-2h2Zm0-4h-2V6h2Z"
          fill="currentColor"
        />
      </svg>
    )
  }
  if (id === 'radio') {
    return (
      <svg viewBox="0 0 24 24" focusable="false">
        <path
          d="M4.9 16.1a9 9 0 0 1 0-8.2l1.5 1.1a7 7 0 0 0 0 6Zm12.7 1.1-1.5-1.1a7 7 0 0 0 0-6l1.5-1.1a9 9 0 0 1 0 8.2ZM7.8 14a5 5 0 0 1 0-4l1.6 1.2a3 3 0 0 0 0 1.6Zm6.8.8-1.6-1.2a3 3 0 0 0 0-1.6L14.6 10a5 5 0 0 1 0 4.8ZM12 14a2 2 0 1 0-2-2 2 2 0 0 0 2 2Z"
          fill="currentColor"
        />
      </svg>
    )
  }
  if (id === 'session') {
    return (
      <svg viewBox="0 0 24 24" focusable="false">
        <path
          d="M12 1 3 5v6c0 5.5 3.8 10.7 9 12 5.2-1.3 9-6.5 9-12V5l-9-4Zm0 10.99h7c-.5 3.9-3.1 7.3-7 8.4v-8.4Zm-1 0V4.26L5 6.94v5.05h6Z"
          fill="currentColor"
        />
      </svg>
    )
  }
  if (id === 'drift') {
    return (
      <svg viewBox="0 0 24 24" focusable="false">
        <path
          d="M3 17.25 9.75 10.5l3 3L21 5.25V3h-2.25L12.75 9 9.75 6 3 12.75v4.5ZM3 21h18v-2H3v2Z"
          fill="currentColor"
        />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" focusable="false">
      <path
        d="M17 7h-4v2h4a3 3 0 0 1 0 6h-4v2h4a5 5 0 0 0 0-10Zm-6 8H7a3 3 0 0 1 0-6h4V7H7a5 5 0 0 0 0 10h4v-2Zm-3-3h8v2H8v-2Z"
        fill="currentColor"
      />
    </svg>
  )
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
  const linkIntervalMs = useAppStore((s) => s.appSettings.linkCheckIntervalMs)
  const serialOn = deriveSerialConnected(device, connectedPaths)
  const loraOn = deriveLoraConnected(device, Date.now(), linkIntervalMs)
  const isSlave = device.role === 'slave'
  const isMaster = device.role === 'master'
  const [boardStatus, setBoardStatus] = useState<BoardStatus | null>(null)
  const filtered = events
    .filter((e) => String(e.device_code ?? '') === device.deviceCode || !e.device_code)
    .slice(-12)
    .reverse()

  useEffect(() => {
    if (!commandsEnabled || !device.comPath || !serialOn) {
      setBoardStatus(null)
      return
    }
    let cancelled = false
    let inFlight = false
    const comPath = device.comPath

    const tick = async () => {
      if (cancelled || inFlight) {
        return
      }
      inFlight = true
      try {
        const st = await queryStatus(comPath)
        if (!cancelled) {
          setBoardStatus(st)
        }
      } catch {
        // Keep last good snapshot; next interval retries.
      } finally {
        inFlight = false
      }
    }

    void tick()
    const id = window.setInterval(() => {
      void tick()
    }, 4000)

    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [commandsEnabled, device.comPath, serialOn, device.deviceCode])

  const pipeline = useMemo(
    () => buildPipeline(boardStatus, serialOn, device.role),
    [boardStatus, serialOn, device.role]
  )

  const statusHint = boardStatus ? hintLabel(boardStatus.hint) : ''

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} aria-hidden />
      <div className="detail-sheet" role="dialog" aria-label="Device detail">
        <div className="sheet-handle" />
        <div className="detail-sheet-header">
          <div className="detail-sheet-heading">
            <h2>{displayDeviceTitle(device)}</h2>
            <p style={{ color: 'var(--text-muted)', margin: 0 }}>
              {device.status === 'error'
                ? device.probeError ?? 'Not a Teensy / no response'
                : `${device.role ?? 'unknown'} · ${device.lastTs ?? '—'}`}
            </p>
          </div>
          <div className="detail-status-icons" aria-label="Device pipeline status">
            {pipeline.map((icon) => (
              <span
                key={icon.id}
                className={`detail-status-icon ${icon.state}`}
                title={icon.title}
                aria-label={`${icon.label}: ${icon.title}`}
              >
                <span className="detail-status-icon-glyph">
                  <PipelineSvg id={icon.id} />
                </span>
              </span>
            ))}
          </div>
        </div>
        <p style={{ color: 'var(--text-muted)', marginTop: 8, fontFamily: 'var(--mono)' }}>
          {device.status === 'ready' && !isSyntheticDeviceCode(device.deviceCode)
            ? `Device code ${formatDeviceCodeForDisplay(device.deviceCode)}`
            : 'No device code yet'}
          {device.comPath ? ` · ${device.comPath}` : ''}
        </p>
        {boardStatus?.driftValid ? (
          <p style={{ color: 'var(--text-muted)', marginTop: 6, fontSize: '0.9rem' }}>
            Drift compensation on SD
            {boardStatus.driftRate1000 != null
              ? `: ${(boardStatus.driftRate1000 / 1000).toFixed(3)} µs/s`
              : ''}
          </p>
        ) : boardStatus != null && serialOn ? (
          <p style={{ color: 'var(--text-muted)', marginTop: 6, fontSize: '0.9rem' }}>
            No drift compensation on SD
          </p>
        ) : null}
        {statusHint && boardStatus?.step !== 'ok' && (
          <p style={{ color: 'var(--text-muted)', marginTop: 8, fontSize: '0.9rem' }}>{statusHint}</p>
        )}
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
