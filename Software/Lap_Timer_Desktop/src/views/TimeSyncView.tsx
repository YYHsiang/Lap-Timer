import { useEffect, useMemo, useState } from 'react'
import { useAppStore, type NdjsonEvent } from '@/store/appStore'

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
  const [testEpoch, setTestEpoch] = useState(0)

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

  // Test panel: poll LapTimerClock (`time`) every 500 ms on Master + connected slaves.
  useEffect(() => {
    if (method !== 'test') {
      return
    }
    let cancelled = false
    const paths = () => {
      const list: string[] = []
      if (masterPath) {
        list.push(masterPath)
      }
      for (const s of connectedSlaves) {
        if (s.comPath) {
          list.push(s.comPath)
        }
      }
      return list
    }
    const tick = async () => {
      if (cancelled) {
        return
      }
      for (const p of paths()) {
        if (cancelled) {
          break
        }
        await window.lapTimer.serial.writeLine(p, 'time')
      }
    }
    void tick()
    const id = window.setInterval(() => {
      void tick()
    }, 500)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [method, masterPath, connectedSlaves])

  const wallClocks = useMemo(() => {
    const byPath = new Map<string, string>()
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (str(e, 'evt') !== 'time') {
        continue
      }
      const com = str(e, 'comPath')
      if (!com || byPath.has(com)) {
        continue
      }
      const tsUs = str(e, 'ts_us') ?? str(e, 'wall') ?? str(e, 'msg')
      if (tsUs) {
        byPath.set(com, tsUs)
      }
    }
    return byPath
  }, [events])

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

  const testArmPaths = useMemo(() => {
    const paths = connectedSlaves.map((d) => d.comPath as string)
    if (masterPath) paths.unshift(masterPath)
    return paths
  }, [masterPath, connectedSlaves])

  /** Pair latest master edge with latest slave edges after last Fire once (testEpoch marker via events). */
  const testDeltas = useMemo(() => {
    const edges = events.filter((e) => str(e, 'evt') === 'sync_gpio_edge')
    // Prefer edges after last sync_gpio_fire once (msg) or last master edge in window
    let startIdx = 0
    for (let i = events.length - 1; i >= 0; i--) {
      if (str(events[i], 'evt') === 'sync_gpio_fire' && str(events[i], 'msg') === 'once') {
        startIdx = i
        break
      }
    }
    const recent = events.slice(startIdx).filter((e) => str(e, 'evt') === 'sync_gpio_edge')
    const pool = recent.length > 0 ? recent : edges.slice(-1 - connectedSlaves.length)

    let masterT: number | undefined
    let masterCom: string | undefined
    for (let i = pool.length - 1; i >= 0; i--) {
      if (str(pool[i], 'role') === 'master') {
        masterT = num(pool[i], 't_us')
        masterCom = str(pool[i], 'comPath')
        break
      }
    }

    const bySlave = new Map<string, { tUs: number; comPath?: string; deviceCode?: string }>()
    for (let i = pool.length - 1; i >= 0; i--) {
      const e = pool[i]
      if (str(e, 'role') !== 'slave') continue
      const com = str(e, 'comPath') ?? ''
      if (bySlave.has(com)) continue
      const tUs = num(e, 't_us')
      if (tUs === undefined) continue
      const deviceCode =
        str(e, 'device_code') ??
        devices.find((d) => d.comPath === com)?.deviceCode ??
        com
      bySlave.set(com, { tUs, comPath: com, deviceCode })
    }

    const rows = [...bySlave.values()].map((s) => ({
      deviceCode: s.deviceCode ?? s.comPath ?? '?',
      comPath: s.comPath,
      slaveTUs: s.tUs,
      masterTUs: masterT,
      deltaUs: masterT !== undefined ? s.tUs - masterT : undefined
    }))

    return { masterTUs: masterT, masterCom, rows, testEpoch }
  }, [events, devices, connectedSlaves.length, testEpoch])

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
            One click: arms connected slaves, then Master drives pin 33. Slaves stamp and report{' '}
            <code>t_us</code> over Serial. Δ = slave − master (local micros).
          </p>
          <div className="time-sync-clocks">
            <div className="time-sync-clock">
              <span className="time-sync-clock-label">Master</span>
              <span className="time-sync-clock-value">
                {masterPath ? (wallClocks.get(masterPath) ?? '—') : '—'}
              </span>
            </div>
            {connectedSlaves.map((s) => (
              <div key={s.deviceCode} className="time-sync-clock">
                <span className="time-sync-clock-label">{s.deviceCode}</span>
                <span className="time-sync-clock-value">
                  {s.comPath ? (wallClocks.get(s.comPath) ?? '—') : '—'}
                </span>
              </div>
            ))}
          </div>
          <div className="time-sync-actions">
            <button
              type="button"
              className="primary"
              disabled={testArmPaths.length < 2 || !masterPath}
              onClick={() => {
                setTestEpoch((n) => n + 1)
                const slaves = connectedSlaves.map((d) => d.comPath as string)
                void runWiredTestPulse(masterPath!, slaves)
              }}
            >
              Send pulse
            </button>
            <button
              type="button"
              className="ghost"
              disabled={testArmPaths.length === 0}
              onClick={() => void sendToPaths('sync gpio disarm', testArmPaths)}
            >
              Disarm
            </button>
          </div>
          {gpioTimeout && str(gpioTimeout, 'role') === 'slave' && (
            <p className="time-sync-error">
              Slave timeout — check wiring (edges={num(gpioTimeout, 'edges')})
            </p>
          )}
          <h3>Time difference</h3>
          <p className="muted">
            Master t_us={testDeltas.masterTUs ?? '—'}
            {testDeltas.masterCom ? ` (${testDeltas.masterCom})` : ''}
          </p>
          <table className="time-sync-delta-table">
            <thead>
              <tr>
                <th>Slave</th>
                <th>COM</th>
                <th>t_us</th>
                <th>Δ (slave − master)</th>
              </tr>
            </thead>
            <tbody>
              {testDeltas.rows.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">
                    Arm → Send pulse → edges appear here
                  </td>
                </tr>
              ) : (
                testDeltas.rows.map((r) => (
                  <tr key={r.comPath ?? r.deviceCode}>
                    <td>{r.deviceCode}</td>
                    <td>{r.comPath}</td>
                    <td>{r.slaveTUs}</td>
                    <td>
                      {r.deltaUs === undefined
                        ? '—'
                        : `${r.deltaUs >= 0 ? '+' : ''}${r.deltaUs} µs`}
                    </td>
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
