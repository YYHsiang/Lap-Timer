import { useState, type ReactNode } from 'react'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import type { TimerMode } from '@/lib/timerTags'
import { AutoxView } from '@/views/AutoxView'
import { SkidpadView } from '@/views/SkidpadView'
import { autoxGateReady, isTimerRunning, runningOtherMode, useAppStore } from '@/store/appStore'

const MODE_NAME: Record<TimerMode, string> = { skidpad: 'Skidpad', autox: 'AutoX' }

type RunState = 'Setup' | 'Ready' | 'Recording' | 'Running'

const DRAWING: Record<TimerMode, ReactNode> = {
  skidpad: (
    <svg viewBox="0 0 240 110" aria-hidden="true">
      <circle cx="78" cy="55" r="38" />
      <circle cx="162" cy="55" r="38" />
      <line className="gate" x1="120" y1="34" x2="120" y2="76" />
    </svg>
  ),
  autox: (
    <svg viewBox="0 0 240 110" aria-hidden="true">
      <rect x="28" y="19" width="184" height="72" rx="36" />
      <line className="gate" x1="120" y1="80" x2="120" y2="102" />
      <circle className="node" cx="46" cy="33" r="6" />
      <circle className="node" cx="194" cy="33" r="6" />
    </svg>
  )
}

function ModeCard(props: { mode: TimerMode; about: string; setup: string; run: RunState; onOpen: () => void }) {
  return (
    <button type="button" className="timer-card" onClick={props.onOpen}>
      <span className="timer-card-head">
        <span className="timer-card-name">{MODE_NAME[props.mode]}</span>
        <span className={`timer-card-run ${props.run.toLowerCase()}`}>{props.run}</span>
      </span>
      {DRAWING[props.mode]}
      <span className="timer-card-about">{props.about}</span>
      <span className="timer-card-setup">{props.setup}</span>
    </button>
  )
}

function TimerChooser() {
  const devices = useAppStore((s) => s.devices)
  const recordingMode = useAppStore((s) => s.recordingMode)
  const skidpadSettings = useAppStore((s) => s.skidpadSettings)
  const autoxSettings = useAppStore((s) => s.autoxSettings)
  const skidpadSession = useAppStore((s) => s.skidpadSession)
  const autoxSession = useAppStore((s) => s.autoxSession)
  const openTimerMode = useAppStore((s) => s.openTimerMode)
  const [pending, setPending] = useState<TimerMode | null>(null)

  const sessions = { skidpadSession, autoxSession }
  const skidpadReady = devices.some(
    (device) => device.role === 'slave' && device.deviceCode === skidpadSettings.startFinishDeviceCode
  )
  const gates = autoxGateReady(autoxSettings, devices)
  const gatesReady = gates.filter(Boolean).length

  const runState = (mode: TimerMode, ready: boolean): RunState => {
    if (!ready) {
      return 'Setup'
    }
    if (recordingMode !== mode) {
      return 'Ready'
    }
    return isTimerRunning(mode, sessions) ? 'Running' : 'Recording'
  }

  const open = (mode: TimerMode) => {
    if (runningOtherMode(mode, sessions)) {
      setPending(mode)
    } else {
      openTimerMode(mode)
    }
  }

  const running = pending ? runningOtherMode(pending, sessions) : null

  return (
    <div className="timer-chooser">
      <h2>Choose a timer</h2>
      <p className="muted">
        {recordingMode
          ? `${MODE_NAME[recordingMode]} is timing gate edges. Opening the other timer moves recording to it.`
          : 'Gate edges are not timed until you open a timer.'}
      </p>
      <div className="timer-cards">
        <ModeCard
          mode="skidpad"
          about="Figure eight with one photoeye. Two right laps, then two left laps."
          setup={skidpadReady ? 'Photoeye assigned' : 'Photoeye not assigned'}
          run={runState('skidpad', skidpadReady)}
          onOpen={() => open('skidpad')}
        />
        <ModeCard
          mode="autox"
          about="Lap course with one photoeye at each gate, up to 8 sections."
          setup={`Gates ${gatesReady}/${gates.length}${
            gatesReady === gates.length && !autoxSession.started ? ' · course not locked' : ''
          }`}
          run={runState('autox', gatesReady === gates.length && autoxSession.started)}
          onOpen={() => open('autox')}
        />
      </div>
      {pending && running && (
        <ConfirmDialog
          title={`${MODE_NAME[running]} lap is running`}
          body={`Opening ${MODE_NAME[pending]} clears the running ${MODE_NAME[running]} lap. Its finished times stay.`}
          confirmLabel={`Open ${MODE_NAME[pending]}`}
          onConfirm={() => {
            openTimerMode(pending)
            setPending(null)
          }}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  )
}

export function TimerView() {
  const timerPage = useAppStore((s) => s.timerPage)
  if (timerPage === 'skidpad') {
    return <SkidpadView />
  }
  if (timerPage === 'autox') {
    return <AutoxView />
  }
  return <TimerChooser />
}
