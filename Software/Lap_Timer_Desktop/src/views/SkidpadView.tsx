import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SkidpadTrackSvg } from '@/components/SkidpadTrackSvg'
import {
  acceptGateEdge,
  createIdleLive,
  EMPTY_TIMES,
  formatSsUuu,
  liveRunningMs,
  parseTsUsToEpochUs,
  phaseLabel,
  RESET_AFTER_FINISH_MS,
  type SkidpadLiveState,
  type SkidpadRunRow
} from '@/lib/skidpadRun'
import {
  deriveLoraConnected,
  formatDeviceCodeForDisplay,
  isSyntheticDeviceCode,
  shortDeviceCode,
  useAppStore,
  type Device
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

function matchesAssignedSlave(evt: Record<string, unknown>, slave: Device | undefined): boolean {
  if (!slave) {
    return false
  }
  const eui = typeof evt.dev_eui === 'string' ? evt.dev_eui.toUpperCase() : undefined
  const addr = typeof evt.dev_addr === 'number' ? evt.dev_addr : undefined
  const slaveEui = (slave.devEui ?? slave.uid64)?.toUpperCase()
  if (eui && slaveEui && eui === slaveEui) {
    return true
  }
  if (addr != null && slave.devAddr != null && addr === slave.devAddr) {
    return true
  }
  return false
}

export function SkidpadView() {
  const devices = useAppStore((s) => s.devices)
  const events = useAppStore((s) => s.events)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const skidpadSettings = useAppStore((s) => s.skidpadSettings)
  const saveSkidpadSettings = useAppStore((s) => s.saveSkidpadSettings)

  const [live, setLive] = useState<SkidpadLiveState>(() => createIdleLive())
  const [history, setHistory] = useState<SkidpadRunRow[]>([])
  const [assignOpen, setAssignOpen] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [flashCells, setFlashCells] = useState(0)
  const processedLenRef = useRef(0)
  const runIdRef = useRef(0)
  const finishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const liveRef = useRef(live)
  liveRef.current = live

  const master = devices.find((d) => d.deviceCode === masterDeviceCode)
  const masterConnected = Boolean(
    master?.comPath && connectedPaths.includes(master.comPath)
  )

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

  const slaveOnline = assignedSlave ? deriveLoraConnected(assignedSlave) : false

  const sensorState = !assignedSlave
    ? 'unassigned'
    : slaveOnline
      ? 'assigned'
      : 'offline'

  const sensorLabel = assignedSlave
    ? shortDeviceCode(assignedSlave.deviceCode) || 'S/F'
    : 'Assign'

  const clearFinishTimer = () => {
    if (finishTimerRef.current) {
      clearTimeout(finishTimerRef.current)
      finishTimerRef.current = null
    }
  }

  const resetDiagram = useCallback(() => {
    clearFinishTimer()
    setLive(createIdleLive())
    setLinkError(null)
  }, [])

  const scheduleAutoReset = useCallback(() => {
    clearFinishTimer()
    finishTimerRef.current = setTimeout(() => {
      setLive(createIdleLive())
    }, RESET_AFTER_FINISH_MS)
  }, [])

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 50)
    return () => {
      window.clearInterval(id)
      clearFinishTimer()
    }
  }, [])

  // Skip backlog on mount / when not listening for edges
  useEffect(() => {
    processedLenRef.current = events.length
  }, [])

  const applyEdge = useCallback(
    (tsUs: string) => {
      const edgeUs = parseTsUsToEpochUs(tsUs)
      if (edgeUs == null) {
        return
      }
      const now = Date.now()
      const result = acceptGateEdge(liveRef.current, edgeUs, now)
      if (!result.ok) {
        return
      }

      setLive(result.state)
      setFlashCells((n) => n + 1)

      if (result.startedNewRun || result.state.triggerCount === 1) {
        // Starting a new live row
      }

      const times = result.state.times
      setHistory((prev) => {
        const copy = [...prev]
        if (result.startedNewRun || result.state.triggerCount === 1) {
          runIdRef.current += 1
          copy.unshift({
            id: runIdRef.current,
            animKey: Date.now(),
            ...EMPTY_TIMES,
            ...times
          })
        } else if (copy.length > 0) {
          copy[0] = {
            ...copy[0],
            ...times,
            animKey: Date.now()
          }
        } else {
          runIdRef.current += 1
          copy.unshift({
            id: runIdRef.current,
            animKey: Date.now(),
            ...times
          })
        }
        return copy.slice(0, 24)
      })

      if (result.finished) {
        scheduleAutoReset()
      } else {
        clearFinishTimer()
      }
    },
    [scheduleAutoReset]
  )

  // Process new gate_edge events
  useEffect(() => {
    const phase = live.phase
    if (
      phase !== 'armed' &&
      phase !== 'lap1' &&
      phase !== 'lap2' &&
      phase !== 'lap3' &&
      phase !== 'lap4' &&
      phase !== 'finished'
    ) {
      processedLenRef.current = events.length
      return
    }

    if (events.length < processedLenRef.current) {
      processedLenRef.current = 0
    }

    const slice = events.slice(processedLenRef.current)
    processedLenRef.current = events.length

    for (const evt of slice) {
      if (evt.evt !== 'gate_edge') {
        continue
      }
      if (!matchesAssignedSlave(evt, assignedSlave)) {
        continue
      }
      const tsUs = typeof evt.ts_us === 'string' ? evt.ts_us : undefined
      if (!tsUs) {
        continue
      }
      applyEdge(tsUs)
    }
  }, [events, live.phase, assignedSlave, applyEdge])

  const handleAssign = async (device: Device) => {
    await saveSkidpadSettings({
      startFinishDeviceCode: device.deviceCode,
      startFinishDevEui: device.devEui ?? device.uid64 ?? null
    })
    setAssignOpen(false)
  }

  const handleStart = async () => {
    setLinkError(null)
    if (!assignedSlave) {
      setLinkError('Assign a start/finish slave first.')
      return
    }
    if (!masterConnected || !master?.comPath) {
      setLinkError('Connect the master over USB.')
      return
    }

    setLive({ ...createIdleLive(), phase: 'linking' })

    if (assignedSlave.comPath && connectedPaths.includes(assignedSlave.comPath)) {
      await window.lapTimer.serial.writeLine(assignedSlave.comPath, 'lw linkcheck 5000')
    }

    const deadline = Date.now() + 8000
    const waitLink = async (): Promise<boolean> => {
      while (Date.now() < deadline) {
        const fresh = useAppStore.getState().devices.find((d) => d.deviceCode === assignedSlave.deviceCode)
        if (fresh && deriveLoraConnected(fresh)) {
          return true
        }
        await new Promise((r) => setTimeout(r, 200))
      }
      return deriveLoraConnected(
        useAppStore.getState().devices.find((d) => d.deviceCode === assignedSlave.deviceCode) ??
          assignedSlave
      )
    }

    const ok = await waitLink()
    if (!ok) {
      setLive(createIdleLive())
      setLinkError('Link check failed — assigned slave not seen over LoRa.')
      return
    }

    processedLenRef.current = useAppStore.getState().events.length
    setLive({ ...createIdleLive(), phase: 'armed' })
  }

  const handleReset = () => {
    resetDiagram()
  }

  const runningMs = liveRunningMs(live, nowMs)
  const canStart =
    Boolean(assignedSlave) &&
    masterConnected &&
    (live.phase === 'idle' || live.phase === 'finished')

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
            {assignedSlave
              ? formatDeviceCodeForDisplay(assignedSlave.deviceCode)
              : '—'}
          </strong>
        </span>
        <span>
          LoRa:{' '}
          <strong className={slaveOnline ? 'ok' : 'bad'}>
            {!assignedSlave ? '—' : slaveOnline ? 'OK' : 'Offline'}
          </strong>
        </span>
        <span>
          Run: <strong>{phaseLabel(live.phase)}</strong>
        </span>
      </div>

      <div className="skidpad-body">
        <section className="skidpad-diagram-pane">
          <SkidpadTrackSvg
            times={live.times}
            runningMs={runningMs}
            activeSlot={activeSlotFromPhase(live.phase)}
            sensorState={sensorState}
            sensorLabel={sensorLabel}
            onSensorClick={() => setAssignOpen(true)}
          />
          <div className="skidpad-controls">
            <button
              type="button"
              className="primary"
              disabled={!canStart || live.phase === 'linking'}
              onClick={() => void handleStart()}
            >
              {live.phase === 'linking' ? 'Checking link…' : 'Start'}
            </button>
            <button
              type="button"
              className="ghost"
              disabled={live.phase === 'idle' && history.length === 0}
              onClick={handleReset}
            >
              Reset
            </button>
            {linkError && <span className="skidpad-link-error">{linkError}</span>}
          </div>
        </section>

        <aside className="skidpad-history-pane" data-flash={flashCells}>
          <h2>Time history</h2>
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
                  history.flatMap((row) => [
                    <tr key={`${row.id}-laps-${row.animKey}`} className="skidpad-history-row">
                      <td rowSpan={2}>{row.id}</td>
                      <td>{row.right1Ms != null ? formatSsUuu(row.right1Ms) : '—'}</td>
                      <td>{row.right2Ms != null ? formatSsUuu(row.right2Ms) : '—'}</td>
                      <td>{row.left1Ms != null ? formatSsUuu(row.left1Ms) : '—'}</td>
                      <td>{row.left2Ms != null ? formatSsUuu(row.left2Ms) : '—'}</td>
                    </tr>,
                    <tr key={`${row.id}-avg-${row.animKey}`} className="skidpad-history-avg-row">
                      <td colSpan={2} className="avg">
                        {row.avgRightMs != null ? formatSsUuu(row.avgRightMs) : '—'}
                      </td>
                      <td colSpan={2} className="avg">
                        {row.avgLeftMs != null ? formatSsUuu(row.avgLeftMs) : '—'}
                      </td>
                    </tr>
                  ])
                )}
              </tbody>
            </table>
          </div>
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
                  const online = deriveLoraConnected(d)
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

