import { memo, useCallback, useMemo, useRef, useState, type SyntheticEvent } from 'react'
import { HistoryPane } from '@/components/HistoryPane'
import { PhotoeyePopover, popoverAnchor, type PopoverAnchor } from '@/components/PhotoeyePopover'
import { RawEdgeList, type RawTagChoice, type RawTagMark } from '@/components/RawEdgeList'
import { SkidpadTrackSvg } from '@/components/SkidpadTrackSvg'
import { TimerStatusBar } from '@/components/TimerStatusBar'
import {
  f1TimeTones,
  formatSsUuu,
  type F1RowTones,
  type F1TimeTone,
  liveRunningMs,
  phaseLabel,
  type SkidpadGateTag,
  type SkidpadLiveState,
  type SkidpadRunRow,
  type SkidpadTimes
} from '@/lib/skidpadRun'
import { useNow } from '@/lib/useNow'
import {
  deriveLoraConnected,
  formatDeviceCodeForDisplay,
  readySlaves,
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

const TAG_CHOICES: RawTagChoice<SkidpadGateTag>[] = [
  { value: 'start', label: 'start', tone: 'start' },
  { value: 'R1', label: 'R1', tone: 'r' },
  { value: 'R2', label: 'R2', tone: 'r' },
  { value: 'L1', label: 'L1', tone: 'l' },
  { value: 'L2', label: 'L2', tone: 'l' }
]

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

function timeText(ms: number | null): string {
  return ms != null ? formatSsUuu(ms) : '—'
}

const SkidpadHistoryTable = memo(function SkidpadHistoryTable(props: {
  history: SkidpadRunRow[]
  tones: Map<number, F1RowTones>
}) {
  return (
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
        {props.history.length === 0 ? (
          <tr>
            <td colSpan={5} className="muted">
              No runs yet
            </td>
          </tr>
        ) : (
          props.history.flatMap((row) => {
            const tones = props.tones.get(row.id)
            return [
              <tr key={`${row.id}-laps-${row.animKey}`} className="skidpad-history-row">
                <td rowSpan={2}>{row.id}</td>
                <td className={timeToneClass(tones?.right1Ms)}>{timeText(row.right1Ms)}</td>
                <td className={timeToneClass(tones?.right2Ms)}>{timeText(row.right2Ms)}</td>
                <td className={timeToneClass(tones?.left1Ms)}>{timeText(row.left1Ms)}</td>
                <td className={timeToneClass(tones?.left2Ms)}>{timeText(row.left2Ms)}</td>
              </tr>,
              <tr key={`${row.id}-avg-${row.animKey}`} className="skidpad-history-avg-row">
                <td colSpan={2} className={avgToneClass(tones?.avgRightMs)}>
                  {timeText(row.avgRightMs)}
                </td>
                <td colSpan={2} className={avgToneClass(tones?.avgLeftMs)}>
                  {timeText(row.avgLeftMs)}
                </td>
              </tr>
            ]
          })
        )}
      </tbody>
    </table>
  )
})

export function SkidpadView() {
  const devices = useAppStore((s) => s.devices)
  const skidpadSettings = useAppStore((s) => s.skidpadSettings)
  const saveSkidpadSettings = useAppStore((s) => s.saveSkidpadSettings)
  const session = useAppStore((s) => s.skidpadSession)
  const resetSkidpadLive = useAppStore((s) => s.resetSkidpadLive)
  const reassignSkidpadTag = useAppStore((s) => s.reassignSkidpadTag)
  const linkIntervalMs = useAppStore((s) => s.appSettings.linkCheckIntervalMs)

  const paneRef = useRef<HTMLElement>(null)
  const [assignAt, setAssignAt] = useState<PopoverAnchor | null>(null)
  const closeAssign = useCallback(() => setAssignAt(null), [])

  const live = session.live
  const history = session.history
  const activeSlot = activeSlotFromPhase(live.phase)
  const nowMs = useNow(activeSlot ? 50 : 1000)

  const assignedSlave = useMemo(() => {
    const code = skidpadSettings.startFinishDeviceCode
    return code ? devices.find((d) => d.deviceCode === code && d.role === 'slave') : undefined
  }, [devices, skidpadSettings.startFinishDeviceCode])
  const slaves = useMemo(() => readySlaves(devices), [devices])
  const slaveOnline = assignedSlave ? deriveLoraConnected(assignedSlave, nowMs, linkIntervalMs) : false

  const tones = useMemo(() => f1TimeTones(history), [history])
  const clockTones = useMemo(() => {
    if (live.phase !== 'finished') {
      return null
    }
    const row = history.find((item) => sameClockTimes(item, live.times))
    return row ? (tones.get(row.id) ?? null) : null
  }, [history, live.phase, live.times, tones])
  const marks = useMemo(() => {
    const out: Record<string, RawTagMark<SkidpadGateTag>> = {}
    for (const [key, mark] of Object.entries(session.tags)) {
      out[key] = { runId: mark.runId, value: mark.tag }
    }
    return out
  }, [session.tags])

  const runText =
    !assignedSlave && (live.phase === 'armed' || live.phase === 'idle')
      ? 'Setup'
      : phaseLabel(live.phase)
  const resetEnabled = live.phase !== 'armed' || live.triggerCount !== 0

  const assign = (device: Device) => {
    void saveSkidpadSettings({
      ...skidpadSettings,
      startFinishDeviceCode: device.deviceCode,
      startFinishDevEui: device.devEui ?? device.uid64 ?? null
    })
    closeAssign()
  }

  const openAssign = (event: SyntheticEvent<Element>) => {
    if (paneRef.current) {
      setAssignAt(popoverAnchor(event, paneRef.current))
    }
  }

  return (
    <div className="skidpad-view">
      <TimerStatusBar
        mode="Skidpad"
        runLabel={runText}
        debounceMs={skidpadSettings.debounceMs}
        onDebounceChange={(debounceMs) => void saveSkidpadSettings({ ...skidpadSettings, debounceMs })}
      >
        <span>
          S/F: <strong>{assignedSlave ? formatDeviceCodeForDisplay(assignedSlave.deviceCode) : '—'}</strong>
        </span>
        <span>
          LoRa:{' '}
          <strong className={!assignedSlave ? undefined : slaveOnline ? 'ok' : 'bad'}>
            {!assignedSlave ? '—' : slaveOnline ? 'OK' : 'Offline'}
          </strong>
        </span>
      </TimerStatusBar>

      <div className="skidpad-body">
        <section className="skidpad-diagram-pane" ref={paneRef}>
          <SkidpadTrackSvg
            times={live.times}
            runningMs={liveRunningMs(live, nowMs)}
            activeSlot={activeSlot}
            tones={clockTones}
            sensorState={!assignedSlave ? 'unassigned' : slaveOnline ? 'assigned' : 'offline'}
            sensorLabel={assignedSlave ? shortDeviceCode(assignedSlave.deviceCode) || 'S/F' : 'Assign'}
            onSensorClick={openAssign}
          />
          <div className="skidpad-controls">
            <button type="button" className="ghost" disabled={!resetEnabled} onClick={resetSkidpadLive}>
              Reset
            </button>
          </div>
          {assignAt && (
            <PhotoeyePopover
              title="Start / finish"
              description="Times every lap of the figure eight. Pick its photoeye."
              anchor={assignAt}
              slaves={slaves}
              selectedCode={skidpadSettings.startFinishDeviceCode}
              openerSelector=".skidpad-sensor"
              onPick={assign}
              onClose={closeAssign}
            />
          )}
        </section>

        <HistoryPane
          flashKey={history[0]?.animKey ?? 0}
          history={<SkidpadHistoryTable history={history} tones={tones} />}
          raw={<RawEdgeList marks={marks} choices={TAG_CHOICES} groupRuns onReassign={reassignSkidpadTag} />}
        />
      </div>
    </div>
  )
}
