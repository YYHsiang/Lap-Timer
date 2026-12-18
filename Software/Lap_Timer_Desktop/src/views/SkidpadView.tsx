import { useEffect, useMemo, useState } from 'react'
import { SkidpadTrackSvg } from '@/components/SkidpadTrackSvg'
import {
  f1TimeTones,
  formatGateWall,
  formatSsUuu,
  type F1TimeTone,
  gateEdgeTagKey,
  liveRunningMs,
  phaseLabel,
  type SkidpadGateTag,
  type SkidpadLiveState,
  type SkidpadTagMark,
  type SkidpadTimes
} from '@/lib/skidpadRun'
import {
  deriveLoraConnected,
  formatDeviceCodeForDisplay,
  isSyntheticDeviceCode,
  shortDeviceCode,
  useAppStore,
  type Device,
  type NdjsonEvent
} from '@/store/appStore'

function activeSlotFromPhase(
  phase: SkidpadLiveState['phase']
): 'r1' | 'r2' | 'l1' | 'l2' | null {
  if (phase === 'lap1') return 'r1'
  if (phase === 'lap2') return 'r2'
  if (phase === 'lap3') return 'l1'
  if (phase === 'lap4') return 'l2'
  return null
}

const TAG_CHOICES: SkidpadGateTag[] = ['start', 'R1', 'R2', 'L1', 'L2']

function tagTone(tag: SkidpadGateTag): string {
  if (tag === 'start') return 'start'
  if (tag === 'L1' || tag === 'L2') return 'l'
  return 'r'
}

function TagMenu(props: {
  mark?: SkidpadTagMark
  open: boolean
  onToggle: () => void
  onPick: (tag: SkidpadGateTag | null) => void
}) {
  return (
    <div className="skidpad-tag-slot">
      <div className="skidpad-tag-anchor" data-open={props.open ? 'true' : undefined}>
        <button
          type="button"
          className={props.mark ? `skidpad-tag ${tagTone(props.mark.tag)}` : 'skidpad-tag skidpad-tag-empty'}
          aria-expanded={props.open}
          aria-label={props.mark ? `Tag ${props.mark.tag}` : 'Assign tag'}
          onClick={props.onToggle}
        >
          {props.mark ? props.mark.tag : 'Tag'}
        </button>
        {props.open && (
          <ul className="skidpad-tag-list">
            {TAG_CHOICES.map((tag) => (
              <li key={tag}>
                <button type="button" className={`skidpad-tag ${tagTone(tag)}`} onClick={() => props.onPick(tag)}>
                  {tag}
                </button>
              </li>
            ))}
            <li>
              <button type="button" className="skidpad-tag skidpad-tag-empty" onClick={() => props.onPick(null)}>
                none
              </button>
            </li>
          </ul>
        )}
      </div>
    </div>
  )
}

function sameClockTimes(row: SkidpadTimes, times: SkidpadTimes): boolean {
  return (
    row.right1Ms === times.right1Ms &&
    row.right2Ms === times.right2Ms &&
    row.avgRightMs === times.avgRightMs &&
    row.left1Ms === times.left1Ms &&
    row.left2Ms === times.left2Ms &&
    row.avgLeftMs === times.avgLeftMs
  )
}

function timeToneClass(tone: F1TimeTone | null | undefined): string | undefined {
  return tone ? `skidpad-time ${tone}` : undefined
}

function avgToneClass(tone: F1TimeTone | null | undefined): string {
  const toneClass = timeToneClass(tone)
  return toneClass ? `avg ${toneClass}` : 'avg'
}

function edgeDeviceLabel(evt: NdjsonEvent): string {
  return typeof evt.device_code === 'string' ? evt.device_code.slice(0, 8).toUpperCase() : '—'
}

function edgeTagKey(evt: NdjsonEvent): string | null {
  const tsUs = typeof evt.ts_us === 'string' ? evt.ts_us : undefined
  if (!tsUs) {
    return null
  }
  return gateEdgeTagKey(
    tsUs,
    typeof evt.dev_eui === 'string' ? evt.dev_eui : undefined,
    typeof evt.dev_addr === 'number' ? evt.dev_addr : undefined,
    typeof evt.device_code === 'string' ? evt.device_code : undefined
  )
}

type RawRow = {
  key: string
  evt: NdjsonEvent
  mark?: SkidpadTagMark
  date: string | null
  hm: string
  ssMmm: string
  full: string
  device: string
}

function RawEdgeList(props: {
  events: NdjsonEvent[]
  tags: Record<string, SkidpadTagMark>
  onReassign: (edgeKey: string, tag: SkidpadGateTag | null, spanRunId: number | null) => void
}) {
  const [openKey, setOpenKey] = useState<string | null>(null)
  const rows = useMemo(() => {
    const built: RawRow[] = []
    let previousDate: string | null = null
    for (const evt of [...props.events].reverse()) {
      if (evt.evt !== 'gate_edge') {
        continue
      }
      const tsUs = typeof evt.ts_us === 'string' ? evt.ts_us : ''
      const wall = tsUs ? formatGateWall(tsUs) : null
      const key = edgeTagKey(evt) ?? `edge-${built.length}`
      const date = wall && wall.date !== previousDate ? wall.date : null
      if (wall) {
        previousDate = wall.date
      }
      built.push({
        key,
        evt,
        mark: props.tags[key],
        date,
        hm: wall?.hm ?? '',
        ssMmm: wall?.ssMmm ?? tsUs,
        full: wall?.full ?? tsUs,
        device: edgeDeviceLabel(evt)
      })
    }
    return built
  }, [props.events, props.tags])

  const spans = useMemo(() => {
    const found = new Map<number, { start: number; end: number }>()
    rows.forEach((row, index) => {
      if (!row.mark) {
        return
      }
      const span = found.get(row.mark.runId)
      if (!span) {
        found.set(row.mark.runId, { start: index, end: index })
      } else {
        span.start = Math.min(span.start, index)
        span.end = Math.max(span.end, index)
      }
    })
    return found
  }, [rows])

  useEffect(() => {
    if (openKey == null) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      const anchor = document.querySelector('.skidpad-tag-anchor[data-open="true"]')
      if (anchor?.contains(target)) return
      setOpenKey(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [openKey])

  return (
    <div className="skidpad-raw">
      <div className="skidpad-raw-head">
        <span>#</span>
        <span>tag</span>
        <span />
      </div>
      {rows.length === 0 ? (
        <p className="muted skidpad-raw-empty">No gate edges yet</p>
      ) : (
        <ul className="skidpad-raw-list">
        {rows.map((row, index) => {
          let span: { runId: number; start: number; end: number } | null = null
          for (const [runId, range] of spans) {
            if (index >= range.start && index <= range.end) {
              span = { runId, ...range }
              break
            }
          }
          const inSpan = span != null && span.start !== span.end
          const isEdge = span != null && (index === span.start || index === span.end)
          const isCenter = span != null && index === Math.floor((span.start + span.end) / 2)
          return (
            <li key={row.key} className="skidpad-raw-row">
              <div
                className={`skidpad-raw-rail${inSpan ? ' in-span' : ''}${
                  inSpan && index === span?.start ? ' is-start' : ''
                }${inSpan && index === span?.end ? ' is-end' : ''}`}
              >
                {isCenter && span ? (
                  <span className="skidpad-raw-num">{span.runId}</span>
                ) : isEdge ? (
                  <span className="skidpad-raw-dot" />
                ) : null}
              </div>
              <TagMenu
                mark={row.mark}
                open={openKey === row.key}
                onToggle={() => setOpenKey((current) => (current === row.key ? null : row.key))}
                onPick={(tag) => {
                  props.onReassign(row.key, tag, row.mark?.runId ?? span?.runId ?? null)
                  setOpenKey(null)
                }}
              />
              <article className="skidpad-raw-card" title={row.full || undefined}>
                {row.date && <div className="skidpad-raw-date">{row.date}</div>}
                <div className="skidpad-raw-time-row">
                  <div className="skidpad-raw-time">
                    {row.hm && <span className="skidpad-raw-hm">{row.hm}</span>}
                    <span className="skidpad-raw-ss">{row.ssMmm || '—'}</span>
                  </div>
                </div>
                <div className="skidpad-raw-device">{row.device}</div>
              </article>
            </li>
          )
        })}
        </ul>
      )}
    </div>
  )
}

export function SkidpadView() {
  const devices = useAppStore((s) => s.devices)
  const events = useAppStore((s) => s.events)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const skidpadSettings = useAppStore((s) => s.skidpadSettings)
  const saveSkidpadSettings = useAppStore((s) => s.saveSkidpadSettings)
  const session = useAppStore((s) => s.skidpadSession)
  const resetSkidpadLive = useAppStore((s) => s.resetSkidpadLive)
  const reassignSkidpadTag = useAppStore((s) => s.reassignSkidpadTag)

  const [assignOpen, setAssignOpen] = useState(false)
  const [pane, setPane] = useState<'history' | 'raw'>('history')
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [debounceText, setDebounceText] = useState(String(skidpadSettings.debounceMs))
  const [debounceFocused, setDebounceFocused] = useState(false)

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 50)
    return () => window.clearInterval(id)
  }, [])

  useEffect(() => {
    if (!debounceFocused) {
      setDebounceText(String(skidpadSettings.debounceMs))
    }
  }, [skidpadSettings.debounceMs, debounceFocused])

  const master = devices.find((d) => d.deviceCode === masterDeviceCode)
  const masterConnected = Boolean(master?.comPath && connectedPaths.includes(master.comPath))

  const assignedSlave = useMemo(() => {
    const code = skidpadSettings.startFinishDeviceCode
    if (!code) {
      return undefined
    }
    return devices.find((d) => d.deviceCode === code && d.role === 'slave')
  }, [devices, skidpadSettings.startFinishDeviceCode])

  const slaves = useMemo(
    () =>
      devices.filter(
        (d) => d.role === 'slave' && d.status === 'ready' && !isSyntheticDeviceCode(d.deviceCode)
      ),
    [devices]
  )

  const linkIntervalMs = useAppStore((s) => s.appSettings.linkCheckIntervalMs)
  const slaveOnline = assignedSlave
    ? deriveLoraConnected(assignedSlave, Date.now(), linkIntervalMs)
    : false
  const sensorState = !assignedSlave ? 'unassigned' : slaveOnline ? 'assigned' : 'offline'
  const sensorLabel = assignedSlave ? shortDeviceCode(assignedSlave.deviceCode) || 'S/F' : 'Assign'

  const live = session.live
  const history = session.history
  const tones = useMemo(() => f1TimeTones(history), [history])
  const clockTones = useMemo(() => {
    if (live.phase !== 'finished') {
      return null
    }
    const row = history.find((item) => sameClockTimes(item, live.times))
    return row ? (tones.get(row.id) ?? null) : null
  }, [history, live.phase, live.times, tones])
  const runningMs = liveRunningMs(live, nowMs)
  const runText =
    !assignedSlave && (live.phase === 'armed' || live.phase === 'idle')
      ? 'Idle'
      : phaseLabel(live.phase)
  const resetEnabled = live.phase !== 'armed' || live.triggerCount !== 0

  const handleAssign = async (device: Device) => {
    await saveSkidpadSettings({
      startFinishDeviceCode: device.deviceCode,
      startFinishDevEui: device.devEui ?? device.uid64 ?? null,
      debounceMs: skidpadSettings.debounceMs
    })
    setAssignOpen(false)
  }

  const handleDebounceChange = (value: string) => {
    setDebounceText(value)
    if (!/^\d+$/.test(value)) {
      return
    }
    const debounceMs = Number(value)
    if (debounceMs === skidpadSettings.debounceMs) {
      return
    }
    void saveSkidpadSettings({
      startFinishDeviceCode: skidpadSettings.startFinishDeviceCode,
      startFinishDevEui: skidpadSettings.startFinishDevEui,
      debounceMs
    })
  }

  return (
    <div className="skidpad-view">
      <div className="skidpad-status-bar">
        <span>
          Master:{' '}
          <strong className={masterConnected ? 'ok' : 'bad'}>
            {masterConnected ? 'Connected' : 'Disconnected'}
          </strong>
        </span>
        <span>
          S/F:{' '}
          <strong>
            {assignedSlave ? formatDeviceCodeForDisplay(assignedSlave.deviceCode) : '—'}
          </strong>
        </span>
        <span>
          LoRa:{' '}
          <strong className={slaveOnline ? 'ok' : 'bad'}>
            {!assignedSlave ? '—' : slaveOnline ? 'OK' : 'Offline'}
          </strong>
        </span>
        <span>
          Run: <strong>{runText}</strong>
        </span>
        <label className="skidpad-debounce">
          Debounce
          <input
            type="text"
            inputMode="numeric"
            aria-label="Debounce milliseconds"
            value={debounceText}
            onFocus={() => setDebounceFocused(true)}
            onBlur={() => {
              setDebounceFocused(false)
              setDebounceText(String(skidpadSettings.debounceMs))
            }}
            onChange={(event) => handleDebounceChange(event.target.value)}
          />
          ms
        </label>
      </div>

      <div className="skidpad-body">
        <section className="skidpad-diagram-pane">
          <SkidpadTrackSvg
            times={live.times}
            runningMs={runningMs}
            activeSlot={activeSlotFromPhase(live.phase)}
            tones={clockTones}
            sensorState={sensorState}
            sensorLabel={sensorLabel}
            onSensorClick={() => setAssignOpen(true)}
          />
          <div className="skidpad-controls">
            <button type="button" className="ghost" disabled={!resetEnabled} onClick={resetSkidpadLive}>
              Reset
            </button>
          </div>
        </section>

        <aside className="skidpad-history-pane" data-flash={history[0]?.animKey ?? 0}>
          <div className="time-sync-capsule skidpad-pane-switch">
            <button
              type="button"
              className={pane === 'history' ? 'active' : ''}
              onClick={() => setPane('history')}
            >
              Time History
            </button>
            <button
              type="button"
              className={pane === 'raw' ? 'active' : ''}
              onClick={() => setPane('raw')}
            >
              Raw data
            </button>
          </div>
          {pane === 'history' ? (
            <div className="skidpad-history-scroll">
              <table className="skidpad-history-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Right 1</th>
                    <th>Right 2</th>
                    <th>Left 1</th>
                    <th>Left 2</th>
                  </tr>
                  <tr className="skidpad-th-avg-row">
                    <th />
                    <th colSpan={2}>Avg Right</th>
                    <th colSpan={2}>Avg Left</th>
                  </tr>
                </thead>
                <tbody>
                  {history.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="muted">
                        No runs yet
                      </td>
                    </tr>
                  ) : (
                    history.flatMap((row) => {
                      const rowTones = tones.get(row.id)
                      return [
                        <tr key={`${row.id}-laps-${row.animKey}`} className="skidpad-history-row">
                          <td rowSpan={2}>{row.id}</td>
                          <td className={timeToneClass(rowTones?.right1Ms)}>
                            {row.right1Ms != null ? formatSsUuu(row.right1Ms) : '—'}
                          </td>
                          <td className={timeToneClass(rowTones?.right2Ms)}>
                            {row.right2Ms != null ? formatSsUuu(row.right2Ms) : '—'}
                          </td>
                          <td className={timeToneClass(rowTones?.left1Ms)}>
                            {row.left1Ms != null ? formatSsUuu(row.left1Ms) : '—'}
                          </td>
                          <td className={timeToneClass(rowTones?.left2Ms)}>
                            {row.left2Ms != null ? formatSsUuu(row.left2Ms) : '—'}
                          </td>
                        </tr>,
                        <tr key={`${row.id}-avg-${row.animKey}`} className="skidpad-history-avg-row">
                          <td colSpan={2} className={avgToneClass(rowTones?.avgRightMs)}>
                            {row.avgRightMs != null ? formatSsUuu(row.avgRightMs) : '—'}
                          </td>
                          <td colSpan={2} className={avgToneClass(rowTones?.avgLeftMs)}>
                            {row.avgLeftMs != null ? formatSsUuu(row.avgLeftMs) : '—'}
                          </td>
                        </tr>
                      ]
                    })
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="skidpad-history-scroll">
              <RawEdgeList
                events={events}
                tags={session.tags}
                onReassign={reassignSkidpadTag}
              />
            </div>
          )}
        </aside>
      </div>

      {assignOpen && (
        <div className="sheet-backdrop" onClick={() => setAssignOpen(false)}>
          <div
            className="detail-sheet skidpad-assign-sheet"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="Assign start/finish slave"
          >
            <div className="sheet-handle" />
            <div className="detail-sheet-header">
              <h2>Start / finish slave</h2>
              <button type="button" className="ghost" onClick={() => setAssignOpen(false)}>
                Close
              </button>
            </div>
            <p className="muted">Select which slave photoeye is at the skidpad S/F line.</p>
            <ul className="skidpad-slave-list">
              {slaves.length === 0 ? (
                <li className="muted">No ready slaves — add/join a slave on Devices first.</li>
              ) : (
                slaves.map((d) => {
                  const online = deriveLoraConnected(d, Date.now(), linkIntervalMs)
                  const selected = d.deviceCode === skidpadSettings.startFinishDeviceCode
                  return (
                    <li key={d.deviceCode}>
                      <button
                        type="button"
                        className={`skidpad-slave-chip${selected ? ' selected' : ''}`}
                        onClick={() => void handleAssign(d)}
                      >
                        <span className={`dot ${online ? 'ok' : 'off'}`} />
                        <span>{formatDeviceCodeForDisplay(d.deviceCode)}</span>
                        <span className="muted">{online ? 'LoRa OK' : 'LoRa stale'}</span>
                      </button>
                    </li>
                  )
                })
              )}
            </ul>
          </div>
        </div>
      )}
    </div>
  )
}
