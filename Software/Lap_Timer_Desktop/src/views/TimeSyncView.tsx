import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore, type NdjsonEvent } from '@/store/appStore'
import { deltaTsUs } from '@/lib/lapTimerTime'

function num(evt: NdjsonEvent, key: string): number | undefined {
  const v = evt[key]
  return typeof v === 'number' ? v : undefined
}

function str(evt: NdjsonEvent, key: string): string | undefined {
  const v = evt[key]
  return typeof v === 'string' ? v : undefined
}

async function sendLine(path: string | undefined, cmd: string) {
  if (!path) {
    alert('No serial path for this device.')
    return
  }
  await window.lapTimer.serial.writeLine(path, cmd)
}

async function sendToPaths(cmd: string, paths: string[]) {
  for (const path of paths) {
    await window.lapTimer.serial.writeLine(path, cmd)
  }
}

/** Arm slaves first, then Master, then pulse — one user action, pin 33 edge. */
async function runWiredTestPulse(masterPath: string, slavePaths: string[]) {
  for (const path of slavePaths) {
    await window.lapTimer.serial.writeLine(path, 'sync gpio arm test')
  }
  await window.lapTimer.serial.writeLine(masterPath, 'sync gpio arm test')
  await window.lapTimer.serial.writeLine(masterPath, 'sync gpio fire once')
}

async function runWiredBurstSync(masterPath: string, slavePath: string) {
  await window.lapTimer.serial.writeLine(slavePath, 'sync gpio arm')
  await window.lapTimer.serial.writeLine(masterPath, 'sync gpio arm')
  await window.lapTimer.serial.writeLine(masterPath, 'sync gpio fire')
}

type SyncMethod = 'wired' | 'rf' | 'test'

type PulsePhase = 'idle' | 'arming' | 'waiting' | 'complete' | 'partial' | 'error'

type TestStepperProps = {
  phase: PulsePhase
  subtitle: string
}

function TestStepper({ phase, subtitle }: TestStepperProps) {
  const steps: { id: PulsePhase; label: string }[] = [
    { id: 'idle', label: 'Idle' },
    { id: 'arming', label: 'Arming' },
    { id: 'waiting', label: 'Waiting' },
    { id: 'complete', label: 'Done' }
  ]

  const stepIndex = (() => {
    if (phase === 'idle') return 0
    if (phase === 'arming') return 1
    if (phase === 'waiting') return 2
    if (phase === 'complete') return 3
    if (phase === 'partial' || phase === 'error') return 3
    return 0
  })()

  const terminalClass = phase === 'partial' ? ' partial' : phase === 'error' ? ' error' : ''

  return (
    <div className="time-sync-stepper-wrap">
      <div className={`time-sync-stepper${terminalClass}`} aria-label="Pulse progress">
        {steps.map((s, i) => {
          let state = 'upcoming'
          if (i < stepIndex) state = 'done'
          else if (i === stepIndex) state = 'active'
          if (i === 3 && (phase === 'partial' || phase === 'error')) {
            state = phase
          }
          return (
            <div key={s.id} className={`time-sync-step time-sync-step-${state}`}>
              <span className="time-sync-step-dot" />
              <span className="time-sync-step-label">{s.label}</span>
              {i < steps.length - 1 && <span className="time-sync-step-line" />}
            </div>
          )
        })}
      </div>
      {subtitle ? <p className="time-sync-stepper-sub">{subtitle}</p> : null}
    </div>
  )
}

export function TimeSyncView() {
  const events = useAppStore((s) => s.events)
  const devices = useAppStore((s) => s.devices)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)

  const masterDevice = devices.find((d) => d.deviceCode === masterDeviceCode)
  const masterPath =
    masterDevice?.comPath && connectedPaths.includes(masterDevice.comPath)
      ? masterDevice.comPath
      : undefined

  const connectedSlaves = useMemo(() => {
    return devices.filter(
      (d) => d.role === 'slave' && d.comPath && connectedPaths.includes(d.comPath)
    )
  }, [devices, connectedPaths])

  const [method, setMethod] = useState<SyncMethod>('test')
  const [selectedSlaveCode, setSelectedSlaveCode] = useState<string | null>(null)
  const [pulsePhase, setPulsePhase] = useState<PulsePhase>('idle')
  const [testEpoch, setTestEpoch] = useState(0)
  const runStartRef = useRef(0)
  const fireAtRef = useRef(0)
  const armCapTimerRef = useRef<number | null>(null)

  const selectedSlave = useMemo(() => {
    if (selectedSlaveCode) {
      const hit = connectedSlaves.find((d) => d.deviceCode === selectedSlaveCode)
      if (hit) return hit
    }
    return connectedSlaves[0] ?? null
  }, [connectedSlaves, selectedSlaveCode])

  const selectedSlavePath = selectedSlave?.comPath

  const [windowMs, setWindowMs] = useState(60000)
  const [listenDelayMs, setListenDelayMs] = useState(0)
  const [armDeadlineMs, setArmDeadlineMs] = useState(120000)
  const [pathDelayUs, setPathDelayUs] = useState(0)

  const expectedTestPaths = useMemo(() => {
    const slaves = connectedSlaves.map((d) => d.comPath).filter(Boolean) as string[]
    return masterPath ? [masterPath, ...slaves] : slaves
  }, [masterPath, connectedSlaves])

  const expectedSlavePaths = useMemo(() => {
    return connectedSlaves.map((d) => d.comPath).filter(Boolean) as string[]
  }, [connectedSlaves])

  const testRunEvents = useMemo(() => {
    return events.slice(runStartRef.current)
  }, [events, testEpoch, pulsePhase])

  const testResults = useMemo(() => {
    const slice = events.slice(runStartRef.current)
    let masterTsUs: string | undefined
    for (let i = slice.length - 1; i >= 0; i--) {
      const e = slice[i]
      if (str(e, 'evt') !== 'sync_gpio_edge' || str(e, 'role') !== 'master') continue
      const ts = str(e, 'ts_us')
      if (ts) {
        masterTsUs = ts
        break
      }
    }

    const rows = connectedSlaves.map((d) => {
      const com = d.comPath ?? ''
      let slaveTsUs: string | undefined
      for (let i = slice.length - 1; i >= 0; i--) {
        const e = slice[i]
        if (str(e, 'evt') !== 'sync_gpio_edge' || str(e, 'role') !== 'slave') continue
        if (str(e, 'comPath') !== com) continue
        slaveTsUs = str(e, 'ts_us')
        break
      }
      const delta =
        masterTsUs && slaveTsUs ? (deltaTsUs(slaveTsUs, masterTsUs) ?? '—') : undefined
      return {
        deviceCode: d.deviceCode,
        comPath: com,
        slaveTsUs,
        delta: delta ?? '—'
      }
    })

    return { masterTsUs, rows }
  }, [events, connectedSlaves, testEpoch])

  const pulseSubtitle = useMemo(() => {
    const slice = testRunEvents
    const armAcks = new Set<string>()
    let edgeSlaves = 0
    const edgeComs = new Set<string>()
    for (const e of slice) {
      if (str(e, 'evt') === 'sync_gpio_arm_ack') {
        const com = str(e, 'comPath')
        if (com) armAcks.add(com)
      }
      if (str(e, 'evt') === 'sync_gpio_edge' && str(e, 'role') === 'slave') {
        const com = str(e, 'comPath')
        if (com && !edgeComs.has(com)) {
          edgeComs.add(com)
          edgeSlaves += 1
        }
      }
    }
    if (pulsePhase === 'arming') {
      return `${armAcks.size}/${expectedTestPaths.length} arm ack`
    }
    if (pulsePhase === 'waiting') {
      return `${edgeSlaves}/${expectedSlavePaths.length} edges`
    }
    if (pulsePhase === 'complete') return 'Complete'
    if (pulsePhase === 'partial') return 'Partial — some slaves missing'
    if (pulsePhase === 'error') return 'Error — check Master wiring'
    return ''
  }, [pulsePhase, testRunEvents, expectedTestPaths.length, expectedSlavePaths.length])

  const pulseBusy = pulsePhase === 'arming' || pulsePhase === 'waiting'

  useEffect(() => {
    if (pulsePhase !== 'arming' && pulsePhase !== 'waiting') {
      return
    }

    const slice = events.slice(runStartRef.current)
    const armAcks = new Set<string>()
    let hasFire = false
    let masterTs: string | undefined
    const slaveEdges = new Set<string>()

    for (const e of slice) {
      const evt = str(e, 'evt')
      const com = str(e, 'comPath')
      if (evt === 'sync_gpio_arm_ack' && com) {
        armAcks.add(com)
      }
      if (evt === 'sync_gpio_fire' && str(e, 'msg') === 'once') {
        hasFire = true
      }
      if (evt === 'sync_gpio_edge') {
        const tsUs = str(e, 'ts_us')
        if (!tsUs) continue
        if (str(e, 'role') === 'master') {
          masterTs = tsUs
        } else if (com) {
          slaveEdges.add(com)
        }
      }
    }

    const allArmed =
      expectedTestPaths.length > 0 && expectedTestPaths.every((p) => armAcks.has(p))

    if (pulsePhase === 'arming' && hasFire && (allArmed || armAcks.size >= expectedSlavePaths.length)) {
      if (armCapTimerRef.current != null) {
        window.clearTimeout(armCapTimerRef.current)
        armCapTimerRef.current = null
      }
      setPulsePhase('waiting')
      return
    }

    if (pulsePhase === 'waiting' && hasFire) {
      const allSlaves =
        expectedSlavePaths.length === 0 ||
        expectedSlavePaths.every((p) => slaveEdges.has(p))
      if (masterTs && allSlaves) {
        setPulsePhase('complete')
        window.setTimeout(() => setPulsePhase('idle'), 2000)
        return
      }

      const fireTime = fireAtRef.current
      if (fireTime > 0 && Date.now() - fireTime > 3500) {
        if (!masterTs) {
          setPulsePhase('error')
        } else {
          setPulsePhase('partial')
        }
      }
    }
  }, [events, pulsePhase, expectedTestPaths, expectedSlavePaths])

  useEffect(() => {
    if (pulsePhase !== 'waiting') {
      return
    }
    const id = window.setInterval(() => {
      const fireTime = fireAtRef.current
      if (fireTime <= 0 || Date.now() - fireTime < 3500) {
        return
      }
      const slice = events.slice(runStartRef.current)
      let masterTs: string | undefined
      const slaveEdges = new Set<string>()
      for (const e of slice) {
        if (str(e, 'evt') !== 'sync_gpio_edge') continue
        const tsUs = str(e, 'ts_us')
        if (!tsUs) continue
        const com = str(e, 'comPath')
        if (str(e, 'role') === 'master') masterTs = tsUs
        else if (com) slaveEdges.add(com)
      }
      const allSlaves =
        expectedSlavePaths.length === 0 ||
        expectedSlavePaths.every((p) => slaveEdges.has(p))
      if (masterTs && allSlaves) {
        return
      }
      setPulsePhase(!masterTs ? 'error' : 'partial')
    }, 250)
    return () => window.clearInterval(id)
  }, [pulsePhase, events, expectedSlavePaths])

  useEffect(() => {
    return () => {
      if (armCapTimerRef.current != null) {
        window.clearTimeout(armCapTimerRef.current)
      }
    }
  }, [])

  const onSendPulse = useCallback(async () => {
    if (!masterPath || expectedSlavePaths.length === 0) {
      return
    }
    runStartRef.current = events.length
    fireAtRef.current = 0
    setPulsePhase('arming')
    setTestEpoch((n) => n + 1)
    if (armCapTimerRef.current != null) {
      window.clearTimeout(armCapTimerRef.current)
    }
    armCapTimerRef.current = window.setTimeout(() => {
      setPulsePhase((p) => (p === 'arming' ? 'waiting' : p))
      armCapTimerRef.current = null
    }, 500)
    await runWiredTestPulse(masterPath, expectedSlavePaths)
    fireAtRef.current = Date.now()
  }, [masterPath, expectedSlavePaths, events.length])

  const syncEvents = useMemo(() => {
    return events
      .filter((e) => {
        const evt = str(e, 'evt') ?? ''
        return evt.startsWith('sync_')
      })
      .slice(-40)
      .reverse()
  }, [events])

  const gpioEdges = useMemo(() => {
    return events
      .filter((e) => str(e, 'evt') === 'sync_gpio_edge')
      .slice(-20)
      .reverse()
  }, [events])

  const gpioTimeout = useMemo(() => {
    let timeoutIdx = -1
    let timeoutEvt: NdjsonEvent | undefined
    for (let i = events.length - 1; i >= 0; i--) {
      if (str(events[i], 'evt') === 'sync_gpio_timeout') {
        timeoutIdx = i
        timeoutEvt = events[i]
        break
      }
    }
    if (!timeoutEvt || timeoutIdx < 0) return undefined
    // Suppress stale timeout once a newer arm / edge / fire / test_ok arrives.
    for (let i = timeoutIdx + 1; i < events.length; i++) {
      const e = str(events[i], 'evt')
      if (
        e === 'sync_gpio_edge' ||
        e === 'sync_gpio_arm' ||
        e === 'sync_gpio_arm_ack' ||
        e === 'sync_gpio_disarm_ack' ||
        e === 'sync_gpio_test_ok' ||
        e === 'sync_gpio_burst_done' ||
        (e === 'sync_gpio_fire' && str(events[i], 'msg') === 'once')
      ) {
        return undefined
      }
    }
    return timeoutEvt
  }, [events])

  const gpioBurstDone = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      if (str(events[i], 'evt') === 'sync_gpio_burst_done') {
        return events[i]
      }
    }
    return undefined
  }, [events])

  const lastCommit = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      if (str(events[i], 'evt') === 'sync_commit') {
        return events[i]
      }
    }
    return undefined
  }, [events])

  const armedConfirms = useMemo(() => {
    return events.filter((e) => str(e, 'evt') === 'sync_armed_confirm').slice(-16)
  }, [events])

  const wiredPaths = useMemo(() => {
    const paths: string[] = []
    if (masterPath) paths.push(masterPath)
    if (selectedSlavePath) paths.push(selectedSlavePath)
    return paths
  }, [masterPath, selectedSlavePath])

  return (
    <div className="time-sync-view">
      <section className="time-sync-panel time-sync-chrome">
        <h2>Time sync</h2>
        <p className="muted">
          Master: {masterPath ?? 'not connected'}. Choose method; pick a slave for Wired/RF.
        </p>

        <div className="time-sync-capsule" role="tablist" aria-label="Sync method">
          <button
            type="button"
            role="tab"
            aria-selected={method === 'test'}
            className={method === 'test' ? 'active' : ''}
            onClick={() => setMethod('test')}
          >
            Test
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={method === 'wired'}
            className={method === 'wired' ? 'active' : ''}
            onClick={() => setMethod('wired')}
          >
            Wired
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={method === 'rf'}
            className={method === 'rf' ? 'active' : ''}
            onClick={() => setMethod('rf')}
          >
            RF
          </button>
        </div>

        <h3>Slaves</h3>
        {connectedSlaves.length === 0 ? (
          <p className="muted">No connected slaves</p>
        ) : (
          <ul className="time-sync-slave-list">
            {connectedSlaves.map((d) => {
              const selected = selectedSlave?.deviceCode === d.deviceCode
              return (
                <li key={d.deviceCode}>
                  <button
                    type="button"
                    className={`time-sync-slave${selected ? ' selected' : ''}`}
                    onClick={() => setSelectedSlaveCode(d.deviceCode)}
                    title={d.comPath}
                  >
                    <span className="time-sync-slave-code">{d.deviceCode}</span>
                    <span className="time-sync-slave-meta">{d.comPath}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        {lastCommit && (
          <div className="time-sync-commit">
            <strong>Last sync_commit</strong>
            <div>
              sync_id={num(lastCommit, 'sync_id')} offset_us={num(lastCommit, 'offset_us')}{' '}
              path_delay_us={num(lastCommit, 'path_delay_us')}
            </div>
          </div>
        )}
      </section>

      {method === 'test' ? (
        <section className="time-sync-panel time-sync-test-panel">
          <h2>Test (single wired edge)</h2>
          <p className="muted">
            One click arms slaves and Master, then drives pin 33 once. LapTimerClock is read at the
            edge — clocks are not adjusted.
          </p>

          <TestStepper phase={pulsePhase} subtitle={pulseSubtitle} />

          <div className="time-sync-actions">
            <button
              type="button"
              className={`primary time-sync-pulse-btn${pulseBusy ? ' is-busy' : ''}${pulsePhase === 'complete' ? ' is-done' : ''}`}
              disabled={!masterPath || expectedSlavePaths.length === 0 || pulseBusy}
              onClick={() => void onSendPulse()}
            >
              Send pulse
            </button>
          </div>

          {(pulsePhase === 'partial' || pulsePhase === 'error') && (
            <p className="time-sync-error">
              {pulsePhase === 'error'
                ? 'Master edge missing — check wiring'
                : 'Some slaves did not respond — check wiring'}
            </p>
          )}

          <h3>Master at edge</h3>
          <p className="time-sync-master-ts">{testResults.masterTsUs ?? '—'}</p>

          <h3>Time difference</h3>
          <table className="time-sync-delta-table">
            <thead>
              <tr>
                <th>Slave</th>
                <th>COM</th>
                <th>Slave at edge</th>
                <th>Δ (slave − master)</th>
              </tr>
            </thead>
            <tbody>
              {testResults.rows.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">
                    Send pulse to capture LapTimerClock at edge
                  </td>
                </tr>
              ) : (
                testResults.rows.map((r) => (
                  <tr key={r.comPath ?? r.deviceCode}>
                    <td>{r.deviceCode}</td>
                    <td>{r.comPath}</td>
                    <td>{r.slaveTsUs ?? (pulseBusy ? '…' : '—')}</td>
                    <td>{r.delta}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>
      ) : method === 'wired' ? (
        <section className="time-sync-panel">
          <h2>Wired (GPIO pin 33)</h2>
          <p className="muted">
            One click: arm selected slave + Master, then 8-pulse burst. Master announces first-edge{' '}
            <code>T0</code>; slave fits <code>T0 + i×gap</code>.
          </p>
          <p className="muted">
            Target: {selectedSlave ? `${selectedSlave.deviceCode} (${selectedSlavePath})` : 'select a slave'}
          </p>
          <div className="time-sync-actions">
            <button
              type="button"
              className="primary"
              disabled={!masterPath || !selectedSlavePath}
              onClick={() => {
                void runWiredBurstSync(masterPath!, selectedSlavePath!)
              }}
            >
              Sync now
            </button>
            <button
              type="button"
              className="ghost"
              disabled={wiredPaths.length === 0}
              onClick={() => void sendToPaths('sync gpio disarm', wiredPaths)}
            >
              Disarm
            </button>
          </div>
          <div className="time-sync-row">
            <label>
              path_delay_us
              <input
                type="number"
                value={pathDelayUs}
                onChange={(e) => setPathDelayUs(Number(e.target.value) || 0)}
              />
            </label>
            <button
              type="button"
              className="ghost"
              disabled={!selectedSlavePath}
              onClick={() => void sendLine(selectedSlavePath, `sync pathdelay ${pathDelayUs}`)}
            >
              Set path delay on slave
            </button>
          </div>
          {gpioBurstDone && (
            <p className="muted">
              Last burst_done: {str(gpioBurstDone, 'role')} edges={num(gpioBurstDone, 'edges')}
            </p>
          )}
          {gpioTimeout && (
            <p className="time-sync-error">
              Timeout ({str(gpioTimeout, 'role')}): edges={num(gpioTimeout, 'edges')} — check wiring
            </p>
          )}
          <h3>Recent GPIO edges</h3>
          <ul className="time-sync-list">
            {gpioEdges.length === 0 ? (
              <li className="muted">None yet</li>
            ) : (
              gpioEdges.map((e, i) => (
                <li key={i}>
                  {str(e, 'role')} idx={num(e, 'idx')} t_us={num(e, 't_us')} com={str(e, 'comPath')}
                </li>
              ))
            )}
          </ul>
        </section>
      ) : (
        <section className="time-sync-panel">
          <h2>RF (SF5 short pulse)</h2>
          <p className="muted">
            Class A arm via LinkCheck, then SF5 stamp-only pulse. <code>T_master</code> arrives later
            on FPort-3 <code>SYNC_TIME</code> (TX-done aligned). Selected slave should be joined and
            probing.
          </p>
          <p className="muted">
            Selected: {selectedSlave ? selectedSlave.deviceCode : 'any / all confirming EDs'}
          </p>
          <div className="time-sync-row">
            <label>
              window_ms
              <input
                type="number"
                value={windowMs}
                onChange={(e) => setWindowMs(Number(e.target.value) || 60000)}
              />
            </label>
            <label>
              listen_delay_ms
              <input
                type="number"
                value={listenDelayMs}
                onChange={(e) => setListenDelayMs(Number(e.target.value) || 0)}
              />
            </label>
            <label>
              arm_deadline_ms
              <input
                type="number"
                value={armDeadlineMs}
                onChange={(e) => setArmDeadlineMs(Number(e.target.value) || 120000)}
              />
            </label>
          </div>
          <div className="time-sync-actions">
            <button
              type="button"
              className="primary"
              disabled={!masterPath}
              onClick={() =>
                void sendLine(masterPath, `sync arm ${windowMs} ${listenDelayMs} ${armDeadlineMs}`)
              }
            >
              Start arm
            </button>
            <button
              type="button"
              className="ghost"
              disabled={!masterPath}
              onClick={() => void sendLine(masterPath, 'sync trigger')}
            >
              Force trigger
            </button>
            <button
              type="button"
              className="ghost"
              disabled={!masterPath}
              onClick={() => void sendLine(masterPath, 'sync cancel')}
            >
              Cancel
            </button>
          </div>
          <div className="time-sync-row">
            <label>
              path_delay_us
              <input
                type="number"
                value={pathDelayUs}
                onChange={(e) => setPathDelayUs(Number(e.target.value) || 0)}
              />
            </label>
            <button
              type="button"
              className="ghost"
              disabled={!selectedSlavePath}
              onClick={() => void sendLine(selectedSlavePath, `sync pathdelay ${pathDelayUs}`)}
            >
              Set path delay on slave
            </button>
          </div>
          <h3>Armed confirms</h3>
          <ul className="time-sync-list">
            {armedConfirms.length === 0 ? (
              <li className="muted">None yet</li>
            ) : (
              armedConfirms.map((e, i) => (
                <li key={i}>
                  dev_addr={num(e, 'dev_addr')} confirmed={num(e, 'confirmed')}/{num(e, 'total')}{' '}
                  sync_id={num(e, 'sync_id')}
                </li>
              ))
            )}
          </ul>
        </section>
      )}

      <section className="time-sync-panel time-sync-log">
        <h2>Sync events</h2>
        <ul className="time-sync-list">
          {syncEvents.length === 0 ? (
            <li className="muted">No sync_* events yet</li>
          ) : (
            syncEvents.map((e, i) => (
              <li key={i}>
                <code>{str(e, 'evt')}</code> {str(e, 'msg')} {str(e, 'ts')} {str(e, 'comPath')}
              </li>
            ))
          )}
        </ul>
      </section>
    </div>
  )
}
