import { memo, useCallback, useMemo, useRef, useState, type SyntheticEvent } from 'react'
import { AutoxTrackSvg, type AutoxPinStatus } from '@/components/AutoxTrackSvg'
import { HistoryPane } from '@/components/HistoryPane'
import { PhotoeyePopover, popoverAnchor, type PopoverAnchor } from '@/components/PhotoeyePopover'
import { RawEdgeList, type RawTagChoice, type RawTagMark } from '@/components/RawEdgeList'
import { TimerStatusBar } from '@/components/TimerStatusBar'
import {
  activeSectionIndex,
  autoxGatesAssigned,
  autoxTimeTones,
  canAddAutoxNode,
  formatAutoxTime,
  liveSectionMs,
  MAX_AUTOX_NODES,
  tagLabel,
  type AutoxRunRow
} from '@/lib/autoxRun'
import { photoeyeSync } from '@/lib/clockSync'
import type { F1TimeTone } from '@/lib/skidpadRun'
import { useNow } from '@/lib/useNow'
import {
  autoxGateReady,
  formatDeviceCodeForDisplay,
  readySlaves,
  shortDeviceCode,
  useAppStore,
  type Device
} from '@/store/appStore'

function toneClass(tone: F1TimeTone | null | undefined): string | undefined {
  return tone ? `skidpad-time ${tone}` : undefined
}

function gateName(gateIndex: number): string {
  return gateIndex === 0 ? 'start/finish' : `node ${gateIndex}`
}

const AutoxHistoryTable = memo(function AutoxHistoryTable(props: { history: AutoxRunRow[]; sectionCount: number }) {
  const { history, sectionCount } = props
  const tones = useMemo(() => autoxTimeTones(history), [history])
  const headers = Array.from({ length: sectionCount }, (_, i) => `S${i + 1}`)
  return (
    <table className="skidpad-history-table">
      <thead>
        <tr>
          <th>#</th>
          {headers.map((label) => (
            <th key={label}>{label}</th>
          ))}
          <th>Total</th>
        </tr>
      </thead>
      <tbody>
        {history.length === 0 ? (
          <tr>
            <td colSpan={headers.length + 2} className="muted">
              No laps yet
            </td>
          </tr>
        ) : (
          history.map((row) => {
            const rowTones = tones.get(row.id)
            return (
              <tr key={`${row.id}-${row.animKey}`} className="skidpad-history-row">
                <td>{row.id}</td>
                {headers.map((label, index) => {
                  const ms = row.sections[index] ?? null
                  return (
                    <td key={label} className={toneClass(ms == null ? null : rowTones?.[index])}>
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
  )
})

export function AutoxView() {
  const devices = useAppStore((s) => s.devices)
  const settings = useAppStore((s) => s.autoxSettings)
  const saveAutoxSettings = useAppStore((s) => s.saveAutoxSettings)
  const session = useAppStore((s) => s.autoxSession)
  const startAutox = useAppStore((s) => s.startAutox)
  const resetAutoxLive = useAppStore((s) => s.resetAutoxLive)
  const editAutoxCourse = useAppStore((s) => s.editAutoxCourse)
  const insertAutoxNodeAt = useAppStore((s) => s.insertAutoxNodeAt)
  const removeAutoxNodeAt = useAppStore((s) => s.removeAutoxNodeAt)
  const reassignAutoxTag = useAppStore((s) => s.reassignAutoxTag)
  const syncClock = useAppStore((s) => s.syncClock)
  const setView = useAppStore((s) => s.setView)

  const paneRef = useRef<HTMLElement>(null)
  const [assign, setAssign] = useState<{ gate: number; anchor: PopoverAnchor } | null>(null)
  const closeAssign = useCallback(() => setAssign(null), [])
  const nowMs = useNow(session.live.phase === 'running' ? 50 : 1000)

  const slaves = useMemo(() => readySlaves(devices), [devices])
  const gateReady = autoxGateReady(settings, devices)
  const gatesReady = gateReady.every(Boolean) && autoxGatesAssigned(settings)

  const persist = async (next = useAppStore.getState().autoxSettings) => {
    await saveAutoxSettings(next)
  }

  const addNode = (insertAt: number) => {
    insertAutoxNodeAt(insertAt)
    void persist()
    closeAssign()
  }

  const removeNode = (gateIndex: number) => {
    removeAutoxNodeAt(gateIndex)
    void persist()
    closeAssign()
  }

  const history = session.history
  const sectionCount = settings.nodeCount + 1
  const courseOpen = !session.started
  const canAdd = courseOpen && canAddAutoxNode(settings.nodeCount)
  const canRemove = courseOpen && settings.nodeCount > 0

  const pins: AutoxPinStatus[] = settings.gates.map((gate, gateIndex) => {
    const ready = gateReady[gateIndex]
    const code = gate.deviceCode
    return {
      gateIndex,
      assigned: ready,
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

  // One gate times a lap with a single clock, so only a split course depends on Time Sync.
  const unsynced =
    sectionCount < 2
      ? []
      : settings.gates
          .map((gate) => gate.deviceCode)
          .filter((code): code is string => code != null && photoeyeSync(syncClock, code).state !== 'synced')

  const tagChoices = useMemo<RawTagChoice<number>[]>(
    () =>
      Array.from({ length: settings.nodeCount + 1 }, (_, value) => ({
        value,
        label: tagLabel(value),
        tone: 'start'
      })),
    [settings.nodeCount]
  )
  const marks = useMemo(() => {
    const out: Record<string, RawTagMark<number>> = {}
    for (const [key, mark] of Object.entries(session.tags)) {
      out[key] = { runId: mark.runId, value: mark.gateIndex }
    }
    return out
  }, [session.tags])

  const openAssign = (gate: number, event: SyntheticEvent<Element>) => {
    if (!session.started && paneRef.current) {
      setAssign({ gate, anchor: popoverAnchor(event, paneRef.current) })
    }
  }

  const assignSlave = (device: Device) => {
    if (assign == null) {
      return
    }
    const gates = settings.gates.map((gate, index) =>
      index === assign.gate
        ? { deviceCode: device.deviceCode, devEui: device.devEui ?? device.uid64 ?? null }
        : gate
    )
    void persist({ ...settings, gates })
    closeAssign()
  }

  const usedLabel = (device: Device) => {
    const usedAt = settings.gates.findIndex(
      (gate, index) => index !== assign?.gate && gate.deviceCode === device.deviceCode
    )
    return usedAt < 0 ? null : `In use · ${usedAt === 0 ? 'S/F' : `Node ${usedAt}`}`
  }

  return (
    <div className="skidpad-view autox-view">
      <TimerStatusBar
        mode="AutoX"
        runLabel={session.started ? (session.live.phase === 'running' ? 'Running' : 'Ready') : 'Setup'}
        debounceMs={settings.debounceMs}
        onDebounceChange={(debounceMs) => void persist({ ...settings, debounceMs })}
      >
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
      </TimerStatusBar>

      {unsynced.length > 0 && (
        <div className="timer-sync-warning" role="status">
          <span>
            Not confirmed in sync: <strong>{unsynced.map(formatDeviceCodeForDisplay).join(', ')}</strong>. Section
            times may be wrong.
          </span>
          <button type="button" className="ghost" onClick={() => setView('timesync')}>
            Open Time Sync
          </button>
        </div>
      )}

      <div className="skidpad-body">
        <section className="skidpad-diagram-pane" ref={paneRef}>
          <AutoxTrackSvg
            nodeCount={settings.nodeCount}
            editable={courseOpen}
            pins={pins}
            sections={session.live.sections}
            runningMs={liveSectionMs(session.live, nowMs)}
            activeSection={activeSectionIndex(session)}
            onAddNode={addNode}
            onPinClick={openAssign}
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
                    onClick={(event) => openAssign(gateIndex, event)}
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
                    closeAssign()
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
            <PhotoeyePopover
              title={assign.gate === 0 ? 'Start / finish' : `Node ${assign.gate}`}
              description={
                assign.gate === 0
                  ? 'Starts and ends the lap. Pick its photoeye.'
                  : `Splits S${assign.gate} and S${assign.gate + 1}. Pick its photoeye.`
              }
              anchor={assign.anchor}
              slaves={slaves}
              selectedCode={settings.gates[assign.gate]?.deviceCode ?? null}
              usedLabel={usedLabel}
              openerSelector=".autox-pin, .autox-gate-chip"
              onPick={assignSlave}
              onClose={closeAssign}
              footer={
                assign.gate > 0 && courseOpen ? (
                  <>
                    <div className="photoeye-popover-rule" />
                    <button type="button" className="photoeye-popover-remove" onClick={() => removeNode(assign.gate)}>
                      Remove node
                    </button>
                  </>
                ) : null
              }
            />
          )}
        </section>

        <HistoryPane
          flashKey={history[0]?.animKey ?? 0}
          history={<AutoxHistoryTable history={history} sectionCount={sectionCount} />}
          raw={<RawEdgeList marks={marks} choices={tagChoices} onReassign={reassignAutoxTag} />}
        />
      </div>
    </div>
  )
}
