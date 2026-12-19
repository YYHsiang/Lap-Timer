import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { AutoxTrackSvg, type AutoxPinStatus } from '@/components/AutoxTrackSvg'
import {
  activeSectionIndex,
  autoxTimeTones,
  canAddAutoxNode,
  formatAutoxTime,
  liveSectionMs,
  MAX_AUTOX_NODES,
  tagLabel
} from '@/lib/autoxRun'
import { formatGateWall, gateEdgeMatchesSlave, gateEdgeTagKey, type F1TimeTone } from '@/lib/skidpadRun'
import {
  deriveLoraConnected,
  formatDeviceCodeForDisplay,
  isSyntheticDeviceCode,
  shortDeviceCode,
  useAppStore,
  type Device,
  type NdjsonEvent
} from '@/store/appStore'

function toneClass(tone: F1TimeTone | null | undefined): string | undefined {
  return tone ? `skidpad-time ${tone}` : undefined
}

function edgeKey(evt: NdjsonEvent): string | null {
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

/** Master gate_edge lines carry the master's device_code. The card shows the slave that hit. */
function rawDeviceLabel(evt: NdjsonEvent, devices: Device[]): string {
  const slave = devices.find((device) => device.role === 'slave' && gateEdgeMatchesSlave(evt, device))
  if (slave?.deviceCode) {
    return slave.deviceCode.slice(0, 8).toUpperCase()
  }
  const eui = typeof evt.dev_eui === 'string' ? evt.dev_eui : ''
  if (eui.length >= 8) {
    return eui.slice(-8).toUpperCase()
  }
  return '—'
}

function gateName(gateIndex: number): string {
  return gateIndex === 0 ? 'start/finish' : `node ${gateIndex}`
}

export function AutoxView() {
  const devices = useAppStore((s) => s.devices)
  const events = useAppStore((s) => s.events)
  const connectedPaths = useAppStore((s) => s.connectedPaths)
  const masterDeviceCode = useAppStore((s) => s.masterDeviceCode)
  const settings = useAppStore((s) => s.autoxSettings)
  const saveAutoxSettings = useAppStore((s) => s.saveAutoxSettings)
  const session = useAppStore((s) => s.autoxSession)
  const startAutox = useAppStore((s) => s.startAutox)
  const resetAutoxLive = useAppStore((s) => s.resetAutoxLive)
  const editAutoxCourse = useAppStore((s) => s.editAutoxCourse)
  const insertAutoxNodeAt = useAppStore((s) => s.insertAutoxNodeAt)
  const removeAutoxNodeAt = useAppStore((s) => s.removeAutoxNodeAt)
  const reassignAutoxTag = useAppStore((s) => s.reassignAutoxTag)
  const linkIntervalMs = useAppStore((s) => s.appSettings.linkCheckIntervalMs)

  const paneRef = useRef<HTMLElement>(null)
  const [pane, setPane] = useState<'history' | 'raw'>('history')
  const [assign, setAssign] = useState<{ gate: number; x: number; y: number } | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [debounceText, setDebounceText] = useState(String(settings.debounceMs))
  const [openTagKey, setOpenTagKey] = useState<string | null>(null)

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 50)
    return () => window.clearInterval(id)
  }, [])

  useEffect(() => {
    if (assign == null) {
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) {
        return
      }
      if (target instanceof Element && target.closest('.autox-popover, .autox-pin, .autox-gate-chip')) {
        return
      }
      setAssign(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAssign(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [assign])

  const master = devices.find((d) => d.deviceCode === masterDeviceCode)
  const masterConnected = Boolean(master?.comPath && connectedPaths.includes(master.comPath))
  const slaves = useMemo(
    () =>
      devices.filter(
        (d) => d.role === 'slave' && d.status === 'ready' && !isSyntheticDeviceCode(d.deviceCode)
      ),
    [devices]
  )

  const assignedCodes = settings.gates.map((gate) => gate.deviceCode)
  const gateReady = settings.gates.map((gate) => {
    const code = gate.deviceCode
    return code != null && slaves.some((d) => d.deviceCode === code)
  })
  const gatesReady =
    assignedCodes.length === settings.nodeCount + 1 &&
    gateReady.every(Boolean) &&
    new Set(assignedCodes).size === assignedCodes.length

  const persist = async (next = useAppStore.getState().autoxSettings) => {
    await saveAutoxSettings(next)
  }

  const addNode = (insertAt: number) => {
    insertAutoxNodeAt(insertAt)
    void persist()
    setAssign(null)
  }

  const removeNode = (gateIndex: number) => {
    removeAutoxNodeAt(gateIndex)
    void persist()
    setAssign(null)
  }

  const history = session.history
  const tones = useMemo(() => autoxTimeTones(history), [history])
  const runningMs = liveSectionMs(session.live, nowMs)
  const activeSection = activeSectionIndex(session)
  const sectionCount = settings.nodeCount + 1
  const sectionHeaders = Array.from({ length: sectionCount }, (_, i) => `S${i + 1}`)
  const courseOpen = !session.started
  const canAdd = courseOpen && canAddAutoxNode(settings.nodeCount)
  const canRemove = courseOpen && settings.nodeCount > 0

  const pins: AutoxPinStatus[] = settings.gates.map((gate, gateIndex) => {
    const ready = gateReady[gateIndex]
    const code = gate.deviceCode
    return {
      gateIndex,
      assigned: Boolean(ready),
      label: ready && code ? shortDeviceCode(code) || formatDeviceCodeForDisplay(code) : 'Assign'
    }
  })

  const startReason = (() => {
    if (gatesReady || session.started) {
      return null
    }
    if (slaves.length < sectionCount) {
      return `Need ${sectionCount} ready slaves before Done`
    }
    const missing = gateReady
      .map((ready, index) => (ready ? null : gateName(index)))
      .filter((name): name is string => name != null)
    if (missing.length === 1) {
      return `Assign a photoeye to ${missing[0]} before Done`
    }
    if (missing.length > 1) {
      return `Assign a photoeye to ${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]} before Done`
    }
    return 'Each gate needs its own ready slave'
  })()

  const rawRows = useMemo(() => {
    const rows: Array<{
      key: string
      evt: NdjsonEvent
      date: string | null
      hm: string
      ssMmm: string
      full: string
      device: string
      gateIndex: number | null
      runId: number | null
    }> = []
    let previousDate: string | null = null
    for (const evt of [...events].reverse()) {
      if (evt.evt !== 'gate_edge') {
        continue
      }
      const tsUs = typeof evt.ts_us === 'string' ? evt.ts_us : ''
      const wall = tsUs ? formatGateWall(tsUs) : null
      const key = edgeKey(evt) ?? `edge-${rows.length}`
      const date = wall && wall.date !== previousDate ? wall.date : null
      if (wall) {
        previousDate = wall.date
      }
      const mark = session.tags[key]
      rows.push({
        key,
        evt,
        date,
        hm: wall?.hm ?? '',
        ssMmm: wall?.ssMmm ?? tsUs,
        full: wall?.full ?? tsUs,
        device: rawDeviceLabel(evt, devices),
        gateIndex: mark?.gateIndex ?? null,
        runId: mark?.runId ?? null
      })
    }
    return rows
  }, [events, session.tags, devices])

  const openAssign = (gateIndex: number, clientX: number, clientY: number) => {
    if (session.started) {
      return
    }
    const pane = paneRef.current?.getBoundingClientRect()
    if (!pane) {
      return
    }
    const width = 268
    const x = Math.min(Math.max(8, clientX - pane.left + 12), Math.max(8, pane.width - width - 8))
    const y = Math.min(Math.max(8, clientY - pane.top - 12), Math.max(8, pane.height - 280))
    setAssign({ gate: gateIndex, x, y })
  }

  const assignSlave = async (device: Device) => {
    if (assign == null) {
      return
    }
    const gates = settings.gates.map((gate, index) =>
      index === assign.gate
        ? { deviceCode: device.deviceCode, devEui: device.devEui ?? device.uid64 ?? null }
        : gate
    )
    await persist({ ...settings, gates })
    setAssign(null)
  }

  const runLabel = session.started ? (session.live.phase === 'running' ? 'Running' : 'Ready') : 'Setup'

  return (
    <div className="skidpad-view autox-view">
      <div className="skidpad-status-bar">
        <span>
          Master:{' '}
          <strong className={masterConnected ? 'ok' : 'bad'}>
            {masterConnected ? 'Connected' : 'Disconnected'}
          </strong>
        </span>
        <div className={`autox-stepper${session.started ? ' locked' : ''}`}>
          <span>Sections</span>
          <div className="autox-stepper-box">
            <button
              type="button"
              aria-label="Remove a section"
              disabled={!canRemove}
              onClick={() => removeNode(settings.nodeCount)}
            >
              −
            </button>
            <strong>{sectionCount}</strong>
            <button
              type="button"
              aria-label="Add a section"
              disabled={!canAdd}
              onClick={() => addNode(settings.nodeCount + 1)}
            >
              +
            </button>
          </div>
          {session.started && <span className="autox-locked">locked</span>}
        </div>
        <span>
          Run: <strong>{runLabel}</strong>
        </span>
        <label className="skidpad-debounce">
          Debounce
          <input
            type="text"
            inputMode="numeric"
            aria-label="Debounce milliseconds"
            value={debounceText}
            onBlur={() => setDebounceText(String(settings.debounceMs))}
            onChange={(event) => {
              const value = event.target.value
              setDebounceText(value)
              if (!/^\d+$/.test(value)) {
                return
              }
              void persist({ ...settings, debounceMs: Number(value) })
            }}
          />
          ms
        </label>
      </div>

      <div className="skidpad-body">
        <section className="skidpad-diagram-pane" ref={paneRef}>
          <AutoxTrackSvg
            nodeCount={settings.nodeCount}
            editable={courseOpen}
            pins={pins}
            sections={session.live.sections}
            runningMs={runningMs}
            activeSection={activeSection}
            onAddNode={addNode}
            onPinClick={(gateIndex, event: MouseEvent<SVGGElement>) =>
              openAssign(gateIndex, event.clientX, event.clientY)
            }
          />
          <div className="autox-setup">
            <p className="autox-hint">
              {session.started
                ? 'Course locked. Edit course to change the course.'
                : settings.nodeCount >= MAX_AUTOX_NODES
                  ? 'The lap is at 8 sections. Click a pin to assign its photoeye.'
                  : 'Click + on the track to split a section. Click a pin to assign its photoeye.'}
            </p>
            <div className="autox-gates">
              <span className={gatesReady ? 'ok' : 'need'}>
                Gates {gateReady.filter(Boolean).length}/{sectionCount}
              </span>
              {settings.gates.map((gate, gateIndex) => {
                const ready = gateReady[gateIndex]
                const code = gate.deviceCode
                return (
                  <button
                    key={gateIndex}
                    type="button"
                    className={`autox-gate-chip${ready ? ' ok' : ' need'}`}
                    disabled={session.started}
                    onClick={(event) => openAssign(gateIndex, event.clientX, event.clientY)}
                  >
                    <span className="dot" />
                    <strong>{tagLabel(gateIndex)}</strong>
                    <span className="code">
                      {ready && code ? shortDeviceCode(code) : 'Unassigned'}
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="skidpad-controls autox-controls">
              {session.started ? (
                <button type="button" className="ghost autox-edit" onClick={editAutoxCourse}>
                  Edit course
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={!gatesReady}
                  onClick={() => {
                    startAutox()
                    setAssign(null)
                  }}
                >
                  Done
                </button>
              )}
              <button type="button" className="ghost" onClick={resetAutoxLive}>
                Reset
              </button>
            </div>
            {startReason && <p className="autox-reason">{startReason}</p>}
          </div>
          {assign != null && (
            <div
              className="autox-popover"
              style={{ left: assign.x, top: assign.y }}
              role="dialog"
              aria-label={assign.gate === 0 ? 'Assign start/finish photoeye' : `Assign node ${assign.gate} photoeye`}
            >
              <h2>{assign.gate === 0 ? 'Start / finish' : `Node ${assign.gate}`}</h2>
              <p>
                {assign.gate === 0
                  ? 'Starts and ends the lap. Pick its photoeye.'
                  : `Splits S${assign.gate} and S${assign.gate + 1}. Pick its photoeye.`}
              </p>
              {slaves.length === 0 ? (
                <p className="muted">No ready slaves — add/join a slave on Devices first.</p>
              ) : (
                <ul>
                  {slaves.map((device) => {
                    const usedAt = settings.gates.findIndex(
                      (gate, index) => index !== assign.gate && gate.deviceCode === device.deviceCode
                    )
                    const used = usedAt >= 0
                    const online = deriveLoraConnected(device, Date.now(), linkIntervalMs)
                    const selected = settings.gates[assign.gate]?.deviceCode === device.deviceCode
                    return (
                      <li key={device.deviceCode}>
                        <button
                          type="button"
                          className={selected ? 'selected' : ''}
                          disabled={used}
                          onClick={() => void assignSlave(device)}
                        >
                          <span className={`dot ${online ? 'ok' : 'off'}`} />
                          <span className="code">{formatDeviceCodeForDisplay(device.deviceCode)}</span>
                          <span className={used ? 'muted' : online ? 'ok' : 'muted'}>
                            {used
                              ? `In use · ${usedAt === 0 ? 'S/F' : `Node ${usedAt}`}`
                              : online
                                ? 'LoRa OK'
                                : 'LoRa stale'}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
              {assign.gate > 0 && courseOpen && (
                <>
                  <div className="autox-popover-rule" />
                  <button type="button" className="autox-remove" onClick={() => removeNode(assign.gate)}>
                    Remove node
                  </button>
                </>
              )}
            </div>
          )}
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
            <button type="button" className={pane === 'raw' ? 'active' : ''} onClick={() => setPane('raw')}>
              Raw data
            </button>
          </div>
          {pane === 'history' ? (
            <div className="skidpad-history-scroll">
              <table className="skidpad-history-table">
                <thead>
                  <tr>
                    <th>#</th>
                    {sectionHeaders.map((label) => (
                      <th key={label}>{label}</th>
                    ))}
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {history.length === 0 ? (
                    <tr>
                      <td colSpan={sectionHeaders.length + 2} className="muted">
                        No laps yet
                      </td>
                    </tr>
                  ) : (
                    history.map((row) => {
                      const rowTones = tones.get(row.id)
                      return (
                        <tr key={`${row.id}-${row.animKey}`} className="skidpad-history-row">
                          <td>{row.id}</td>
                          {sectionHeaders.map((_, index) => {
                            const ms = row.sections[index] ?? null
                            return (
                              <td key={index} className={toneClass(ms == null ? null : rowTones?.[index])}>
                                {ms == null ? '—' : formatAutoxTime(ms)}
                              </td>
                            )
                          })}
                          <td className={toneClass(row.totalMs == null ? null : rowTones?.[row.sections.length])}>
                            {row.totalMs == null ? '—' : formatAutoxTime(row.totalMs)}
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="skidpad-history-scroll">
              <div className="skidpad-raw">
                <div className="skidpad-raw-head">
                  <span>#</span>
                  <span>tag</span>
                  <span />
                </div>
                {rawRows.length === 0 ? (
                  <p className="muted skidpad-raw-empty">No gate edges yet</p>
                ) : (
                  <ul className="skidpad-raw-list">
                    {rawRows.map((row) => (
                      <li key={row.key} className="skidpad-raw-row">
                        <div className="skidpad-raw-rail">
                          {row.runId != null ? <span className="skidpad-raw-num">{row.runId}</span> : null}
                        </div>
                        <div className="skidpad-tag-slot">
                          <div className="skidpad-tag-anchor" data-open={openTagKey === row.key ? 'true' : undefined}>
                            <button
                              type="button"
                              className={row.gateIndex == null ? 'skidpad-tag skidpad-tag-empty' : 'skidpad-tag start'}
                              onClick={() => setOpenTagKey((current) => (current === row.key ? null : row.key))}
                            >
                              {row.gateIndex == null ? 'Tag' : tagLabel(row.gateIndex)}
                            </button>
                            {openTagKey === row.key && (
                              <ul className="skidpad-tag-list">
                                {Array.from({ length: settings.nodeCount + 1 }, (_, gateIndex) => (
                                  <li key={gateIndex}>
                                    <button
                                      type="button"
                                      className="skidpad-tag start"
                                      onClick={() => {
                                        reassignAutoxTag(row.key, gateIndex, row.runId)
                                        setOpenTagKey(null)
                                      }}
                                    >
                                      {tagLabel(gateIndex)}
                                    </button>
                                  </li>
                                ))}
                                <li>
                                  <button
                                    type="button"
                                    className="skidpad-tag skidpad-tag-empty"
                                    onClick={() => {
                                      reassignAutoxTag(row.key, null, row.runId)
                                      setOpenTagKey(null)
                                    }}
                                  >
                                    none
                                  </button>
                                </li>
                              </ul>
                            )}
                          </div>
                        </div>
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
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
