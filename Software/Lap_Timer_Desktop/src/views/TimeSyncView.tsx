import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DriftChart } from '@/components/DriftChart'
import { deltaTsUs, deltaUsNumber } from '@/lib/lapTimerTime'
import { useAppStore, type NdjsonEvent } from '@/store/appStore'

function num(evt: NdjsonEvent, key: string): number | undefined {
  const v = evt[key]
  return typeof v === 'number' ? v : undefined
}

function str(evt: NdjsonEvent, key: string): string | undefined {
  const v = evt[key]
  return typeof v === 'string' ? v : undefined
}

function findEdgeTsUs(
  slice: NdjsonEvent[],
  role: 'master' | 'slave',
  opts?: { comPath?: string; idx?: number }
): string | undefined {
  for (let i = slice.length - 1; i >= 0; i--) {
    const e = slice[i]
    if (str(e, 'evt') !== 'sync_gpio_edge' || str(e, 'role') !== role) continue
    if (opts?.comPath != null && str(e, 'comPath') !== opts.comPath) continue
    if (opts?.idx != null && num(e, 'idx') !== opts.idx) continue
    const ts = str(e, 'ts_us')
    if (ts) return ts
  }
  return undefined
}

function runEventSlice(
  events: NdjsonEvent[],
  runStart: number,
  droppedAtRunStart: number,
  eventsDroppedTotal: number
): NdjsonEvent[] {
  const droppedSince = eventsDroppedTotal - droppedAtRunStart
  const effectiveStart = Math.max(0, runStart - droppedSince)
  return events.slice(effectiveStart)
}

async function sendLine(path: string | undefined, cmd: string) {
  if (!path) {
    alert('No serial path for this device.')
    return
  }
  await window.lapTimer.serial.writeLine(path, cmd)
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

function settlePulsePhase(setPhase: (p: PulsePhase) => void, phase: 'complete' | 'partial' | 'error') {
  setPhase(phase)
  window.setTimeout(() => setPhase('idle'), 2000)
}

type DriftSample = { tSec: number; deltaUs: number }

const DRIFT_MAX_POINTS = 500
const DRIFT_COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#06b6d4']

type SyncStepperProps = {
  phase: PulsePhase
  subtitle: string
}

function SyncStepper({ phase, subtitle }: SyncStepperProps) {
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
      <p className="time-sync-stepper-sub">{subtitle || '\u00a0'}</p>
    </div>
  )
}

export function TimeSyncView() {
  const events = useAppStore((s) => s.events)
  const eventsDroppedTotal = useAppStore((s) => s.eventsDroppedTotal)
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
  const runStartDroppedRef = useRef(0)
  const fireAtRef = useRef(0)
  const armCapTimerRef = useRef<number | null>(null)

  const [wiredPhase, setWiredPhase] = useState<PulsePhase>('idle')
  const [wiredEpoch, setWiredEpoch] = useState(0)
  const wiredRunStartRef = useRef(0)
  const wiredRunStartDroppedRef = useRef(0)
  const wiredFireAtRef = useRef(0)
  const wiredArmCapTimerRef = useRef<number | null>(null)

  const [continuousOn, setContinuousOn] = useState(false)
  const [intervalSec, setIntervalSec] = useState(3)
  const [driftSeriesBySlave, setDriftSeriesBySlave] = useState<Record<string, DriftSample[]>>({})
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(() => new Set())
  const continuousStartMsRef = useRef(0)
  const nextPulseTimerRef = useRef<number | null>(null)
  const continuousOnRef = useRef(false)
  const continuousKickRef = useRef(false)
  const prevPulsePhaseRef = useRef<PulsePhase>('idle')
  const onSendPulseRef = useRef<() => Promise<void>>(async () => {})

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

  const expectedWiredPaths = useMemo(() => {
    const paths: string[] = []
    if (selectedSlavePath) paths.push(selectedSlavePath)
    if (masterPath) paths.push(masterPath)
    return paths
  }, [selectedSlavePath, masterPath])

  const testRunEvents = useMemo(() => {
    return runEventSlice(
      events,
      runStartRef.current,
      runStartDroppedRef.current,
      eventsDroppedTotal
    )
  }, [events, testEpoch, pulsePhase, eventsDroppedTotal])

  const testResults = useMemo(() => {
    const slice = runEventSlice(
      events,
      runStartRef.current,
      runStartDroppedRef.current,
      eventsDroppedTotal
    )
    const masterTsUs = findEdgeTsUs(slice, 'master')

    const rows = connectedSlaves.map((d) => {
      const com = d.comPath ?? ''
      const slaveTsUs = com ? findEdgeTsUs(slice, 'slave', { comPath: com }) : undefined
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
  }, [events, connectedSlaves, testEpoch, eventsDroppedTotal])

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

  const driftChartSeries = useMemo(() => {
    return connectedSlaves.map((d, i) => ({
      deviceCode: d.deviceCode,
      points: driftSeriesBySlave[d.deviceCode] ?? [],
      color: DRIFT_COLORS[i % DRIFT_COLORS.length]
    }))
  }, [connectedSlaves, driftSeriesBySlave])

  const canRunTest = Boolean(masterPath && expectedSlavePaths.length > 0)

  const handleContinuousToggle = useCallback(() => {
    setContinuousOn((wasOn) => {
      const next = !wasOn
      continuousOnRef.current = next
      if (next) {
        continuousStartMsRef.current = Date.now()
        continuousKickRef.current = true
      } else if (nextPulseTimerRef.current != null) {
        window.clearTimeout(nextPulseTimerRef.current)
        nextPulseTimerRef.current = null
      }
      return next
    })
  }, [])

  const handleToggleSeries = useCallback((deviceCode: string) => {
    setHiddenSeries((prev) => {
      const next = new Set(prev)
      if (next.has(deviceCode)) {
        next.delete(deviceCode)
      } else {
        next.add(deviceCode)
      }
      return next
    })
  }, [])

  const clearDriftSeries = useCallback(() => {
    setDriftSeriesBySlave({})
    setHiddenSeries(new Set())
    if (continuousOnRef.current) {
      continuousStartMsRef.current = Date.now()
    }
  }, [])

  const wiredRunEvents = useMemo(() => {
    return runEventSlice(
      events,
      wiredRunStartRef.current,
      wiredRunStartDroppedRef.current,
      eventsDroppedTotal
    )
  }, [events, wiredEpoch, wiredPhase, eventsDroppedTotal])

  const wiredResults = useMemo(() => {
    const slice = runEventSlice(
      events,
      wiredRunStartRef.current,
      wiredRunStartDroppedRef.current,
      eventsDroppedTotal
    )
    const masterTsUs =
      findEdgeTsUs(slice, 'master', { idx: 0 }) ?? findEdgeTsUs(slice, 'master')
    const com = selectedSlavePath ?? ''
    const slaveTsUs = com
      ? findEdgeTsUs(slice, 'slave', { comPath: com, idx: 0 }) ??
        findEdgeTsUs(slice, 'slave', { comPath: com })
      : undefined
    const delta =
      masterTsUs && slaveTsUs ? (deltaTsUs(slaveTsUs, masterTsUs) ?? '—') : '—'
    const row = selectedSlave
      ? {
          deviceCode: selectedSlave.deviceCode,
          comPath: com,
          slaveTsUs,
          delta
        }
      : null
    return { masterTsUs, row }
  }, [events, selectedSlave, selectedSlavePath, wiredEpoch, eventsDroppedTotal])

  const wiredSubtitle = useMemo(() => {
    const slice = wiredRunEvents
    const armed = new Set<string>()
    let masterBurstDone = false
    let slaveBurstDone = false
    for (const e of slice) {
      const evt = str(e, 'evt')
      const com = str(e, 'comPath')
      if (evt === 'sync_gpio_arm' && com) {
        armed.add(com)
      }
      if (evt === 'sync_gpio_burst_done') {
        if (str(e, 'role') === 'master') masterBurstDone = true
        if (str(e, 'role') === 'slave' && com === selectedSlavePath) slaveBurstDone = true
      }
    }
    if (wiredPhase === 'arming') {
      return `${armed.size}/${expectedWiredPaths.length} armed`
    }
    if (wiredPhase === 'waiting') {
      const burstParts: string[] = []
      if (masterBurstDone) burstParts.push('master')
      if (slaveBurstDone) burstParts.push('slave')
      if (burstParts.length > 0) {
        return `burst: ${burstParts.join('/')} done`
      }
      if (wiredResults.masterTsUs && wiredResults.row?.slaveTsUs) {
        return 'T0 captured'
      }
      return 'Waiting for burst…'
    }
    if (wiredPhase === 'complete') return 'Complete'
    if (wiredPhase === 'partial') return 'Partial — slave missing'
    if (wiredPhase === 'error') return 'Error — check wiring'
    return ''
  }, [
    wiredPhase,
    wiredRunEvents,
    expectedWiredPaths.length,
    selectedSlavePath,
    wiredResults.masterTsUs,
    wiredResults.row?.slaveTsUs
  ])

  const wiredBusy = wiredPhase === 'arming' || wiredPhase === 'waiting'

  const wiredCommit = useMemo(() => {
    const droppedSince = eventsDroppedTotal - wiredRunStartDroppedRef.current
    const start = Math.max(0, wiredRunStartRef.current - droppedSince)
    for (let i = events.length - 1; i >= start; i--) {
      const e = events[i]
      if (str(e, 'evt') !== 'sync_commit') continue
      if (selectedSlavePath && str(e, 'comPath') !== selectedSlavePath) continue
      return e
    }
    return undefined
  }, [events, wiredEpoch, selectedSlavePath, eventsDroppedTotal])

  useEffect(() => {
    if (pulsePhase !== 'arming' && pulsePhase !== 'waiting') {
      return
    }

    const slice = runEventSlice(
      events,
      runStartRef.current,
      runStartDroppedRef.current,
      eventsDroppedTotal
    )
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
        settlePulsePhase(setPulsePhase, 'complete')
        return
      }

      const fireTime = fireAtRef.current
      if (fireTime > 0 && Date.now() - fireTime > 3500) {
        settlePulsePhase(setPulsePhase, !masterTs ? 'error' : 'partial')
      }
    }
  }, [events, pulsePhase, expectedTestPaths, expectedSlavePaths, eventsDroppedTotal])

  useEffect(() => {
    if (pulsePhase !== 'waiting') {
      return
    }
    const id = window.setInterval(() => {
      const fireTime = fireAtRef.current
      if (fireTime <= 0 || Date.now() - fireTime < 3500) {
        return
      }
      const slice = runEventSlice(
        events,
        runStartRef.current,
        runStartDroppedRef.current,
        eventsDroppedTotal
      )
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
      settlePulsePhase(setPulsePhase, !masterTs ? 'error' : 'partial')
    }, 250)
    return () => window.clearInterval(id)
  }, [pulsePhase, events, expectedSlavePaths, eventsDroppedTotal])

  useEffect(() => {
    return () => {
      if (armCapTimerRef.current != null) {
        window.clearTimeout(armCapTimerRef.current)
      }
      if (wiredArmCapTimerRef.current != null) {
        window.clearTimeout(wiredArmCapTimerRef.current)
      }
      if (nextPulseTimerRef.current != null) {
        window.clearTimeout(nextPulseTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    continuousOnRef.current = continuousOn
  }, [continuousOn])

  const onWiredSyncNow = useCallback(async () => {
    if (!masterPath || !selectedSlavePath) {
      return
    }
    wiredRunStartRef.current = events.length
    wiredRunStartDroppedRef.current = eventsDroppedTotal
    wiredFireAtRef.current = 0
    setWiredPhase('arming')
    setWiredEpoch((n) => n + 1)
    if (wiredArmCapTimerRef.current != null) {
      window.clearTimeout(wiredArmCapTimerRef.current)
    }
    wiredArmCapTimerRef.current = window.setTimeout(() => {
      setWiredPhase((p) => (p === 'arming' ? 'waiting' : p))
      wiredArmCapTimerRef.current = null
    }, 500)
    await runWiredBurstSync(masterPath, selectedSlavePath)
    wiredFireAtRef.current = Date.now()
  }, [masterPath, selectedSlavePath, events.length, eventsDroppedTotal])

  useEffect(() => {
    if (wiredPhase !== 'arming' && wiredPhase !== 'waiting') {
      return
    }

    const slice = runEventSlice(
      events,
      wiredRunStartRef.current,
      wiredRunStartDroppedRef.current,
      eventsDroppedTotal
    )
    const armed = new Set<string>()
    let hasFire = false
    let hasTimeout = false

    for (const e of slice) {
      const evt = str(e, 'evt')
      const com = str(e, 'comPath')
      if (evt === 'sync_gpio_arm' && com) {
        armed.add(com)
      }
      if (evt === 'sync_gpio_fire' && str(e, 'msg') === 'burst') {
        hasFire = true
      }
      if (evt === 'sync_gpio_timeout') {
        hasTimeout = true
      }
    }

    let masterT0 = findEdgeTsUs(slice, 'master', { idx: 0 })
    if (!masterT0) {
      masterT0 = findEdgeTsUs(slice, 'master')
    }
    let slaveT0: string | undefined
    if (selectedSlavePath) {
      slaveT0 = findEdgeTsUs(slice, 'slave', { comPath: selectedSlavePath, idx: 0 })
      if (!slaveT0) {
        slaveT0 = findEdgeTsUs(slice, 'slave', { comPath: selectedSlavePath })
      }
    }

    if (hasTimeout) {
      // Slave timeout is common when wiring is bad; don't report "master missing" if T0 arrived.
      settlePulsePhase(setWiredPhase, masterT0 ? 'partial' : 'error')
      return
    }

    const allArmed =
      expectedWiredPaths.length > 0 && expectedWiredPaths.every((p) => armed.has(p))

    if (wiredPhase === 'arming' && hasFire && (allArmed || (masterPath && armed.has(masterPath)))) {
      if (wiredArmCapTimerRef.current != null) {
        window.clearTimeout(wiredArmCapTimerRef.current)
        wiredArmCapTimerRef.current = null
      }
      setWiredPhase('waiting')
      return
    }

    if (wiredPhase === 'waiting' && hasFire) {
      if (masterT0 && slaveT0) {
        settlePulsePhase(setWiredPhase, 'complete')
        return
      }

      const fireTime = wiredFireAtRef.current
      if (fireTime > 0 && Date.now() - fireTime > 3500) {
        settlePulsePhase(setWiredPhase, !masterT0 ? 'error' : 'partial')
      }
    }
  }, [events, wiredPhase, expectedWiredPaths, selectedSlavePath, masterPath, eventsDroppedTotal])

  useEffect(() => {
    if (wiredPhase !== 'waiting') {
      return
    }
    const id = window.setInterval(() => {
      const fireTime = wiredFireAtRef.current
      if (fireTime <= 0 || Date.now() - fireTime < 3500) {
        return
      }
      const slice = runEventSlice(
        events,
        wiredRunStartRef.current,
        wiredRunStartDroppedRef.current,
        eventsDroppedTotal
      )
      let masterT0 = findEdgeTsUs(slice, 'master', { idx: 0 })
      if (!masterT0) {
        masterT0 = findEdgeTsUs(slice, 'master')
      }
      let slaveT0 = selectedSlavePath
        ? findEdgeTsUs(slice, 'slave', { comPath: selectedSlavePath, idx: 0 })
        : undefined
      if (!slaveT0 && selectedSlavePath) {
        slaveT0 = findEdgeTsUs(slice, 'slave', { comPath: selectedSlavePath })
      }
      if (masterT0 && slaveT0) {
        return
      }
      settlePulsePhase(setWiredPhase, !masterT0 ? 'error' : 'partial')
    }, 250)
    return () => window.clearInterval(id)
  }, [wiredPhase, events, selectedSlavePath, eventsDroppedTotal])

  const onSendPulse = useCallback(async () => {
    if (!masterPath || expectedSlavePaths.length === 0) {
      return
    }
    runStartRef.current = events.length
    runStartDroppedRef.current = eventsDroppedTotal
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
  }, [masterPath, expectedSlavePaths, events.length, eventsDroppedTotal])

  onSendPulseRef.current = onSendPulse

  useEffect(() => {
    if (!continuousKickRef.current) {
      return
    }
    if (!continuousOn || pulseBusy || pulsePhase !== 'idle') {
      return
    }
    continuousKickRef.current = false
    void onSendPulseRef.current()
  }, [continuousOn, pulseBusy, pulsePhase])

  useEffect(() => {
    const prev = prevPulsePhaseRef.current
    if (prev === pulsePhase) {
      return
    }
    prevPulsePhaseRef.current = pulsePhase

    // Sample once on transition into complete (not on every testResults update while Done).
    if (
      pulsePhase === 'complete' &&
      prev !== 'complete' &&
      continuousOnRef.current &&
      continuousStartMsRef.current > 0
    ) {
      const tSec = (Date.now() - continuousStartMsRef.current) / 1000
      const masterTs = testResults.masterTsUs
      if (masterTs) {
        setDriftSeriesBySlave((prevSeries) => {
          const next = { ...prevSeries }
          for (const row of testResults.rows) {
            if (!row.slaveTsUs) {
              continue
            }
            const delta = deltaUsNumber(row.slaveTsUs, masterTs)
            if (delta == null) {
              continue
            }
            const arr = [...(next[row.deviceCode] ?? []), { tSec, deltaUs: delta }]
            next[row.deviceCode] =
              arr.length > DRIFT_MAX_POINTS ? arr.slice(-DRIFT_MAX_POINTS) : arr
          }
          return next
        })
      }
    }

    if (
      continuousOnRef.current &&
      pulsePhase === 'idle' &&
      (prev === 'complete' || prev === 'partial' || prev === 'error')
    ) {
      if (nextPulseTimerRef.current != null) {
        window.clearTimeout(nextPulseTimerRef.current)
      }
      nextPulseTimerRef.current = window.setTimeout(() => {
        nextPulseTimerRef.current = null
        if (continuousOnRef.current && prevPulsePhaseRef.current === 'idle') {
          void onSendPulseRef.current()
        }
      }, intervalSec * 1000)
    }
  }, [pulsePhase, intervalSec, testResults])

  const syncEvents = useMemo(() => {
    return events
      .filter((e) => {
        const evt = str(e, 'evt') ?? ''
        return evt.startsWith('sync_')
      })
      .slice(-40)
      .reverse()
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

          <SyncStepper phase={pulsePhase} subtitle={pulseSubtitle} />

          <div className="time-sync-actions time-sync-actions-row">
            <button
              type="button"
              className={`primary time-sync-pulse-btn${pulseBusy ? ' is-busy' : ''}${pulsePhase === 'complete' ? ' is-done' : ''}`}
              disabled={!canRunTest || pulseBusy || continuousOn}
              onClick={() => void onSendPulse()}
            >
              Send pulse
            </button>
            <label className="time-sync-switch-wrap">
              <span className="time-sync-switch-label">Continuous</span>
              <button
                type="button"
                role="switch"
                aria-checked={continuousOn}
                className={`time-sync-switch${continuousOn ? ' is-on' : ''}`}
                disabled={!canRunTest}
                onClick={handleContinuousToggle}
              >
                <span className="time-sync-switch-knob" />
              </button>
            </label>
            {continuousOn ? (
              <label className="time-sync-interval">
                Interval
                <input
                  type="number"
                  min={1}
                  value={intervalSec}
                  onChange={(e) => setIntervalSec(Math.max(1, Number(e.target.value) || 3))}
                />
                s
              </label>
            ) : null}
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

          <DriftChart
            series={driftChartSeries}
            hiddenSeries={hiddenSeries}
            onToggleSeries={handleToggleSeries}
          />

          <div className="time-sync-actions">
            <button type="button" className="ghost" onClick={clearDriftSeries}>
              Clear series
            </button>
          </div>
        </section>
      ) : method === 'wired' ? (
        <section className="time-sync-panel time-sync-wired-panel">
          <h2>Wired (GPIO pin 33)</h2>
          <p className="muted">
            One click: arm selected slave + Master, then 8-pulse burst. Master announces first-edge{' '}
            <code>T0</code>; slave fits <code>T0 + i×gap</code> over LoRa.
          </p>
          <p className="muted">
            Target: {selectedSlave ? `${selectedSlave.deviceCode} (${selectedSlavePath})` : 'select a slave'}
          </p>

          <SyncStepper phase={wiredPhase} subtitle={wiredSubtitle} />

          <div className="time-sync-actions">
            <button
              type="button"
              className={`primary time-sync-pulse-btn${wiredBusy ? ' is-busy' : ''}${wiredPhase === 'complete' ? ' is-done' : ''}`}
              disabled={!masterPath || !selectedSlavePath || wiredBusy}
              onClick={() => void onWiredSyncNow()}
            >
              Sync now
            </button>
          </div>

          {(wiredPhase === 'partial' || wiredPhase === 'error') && (
            <p className="time-sync-error">
              {wiredPhase === 'error'
                ? 'Master edge missing — check wiring'
                : 'Selected slave did not respond — check wiring'}
            </p>
          )}

          <h3>Master at edge (T0)</h3>
          <p className="time-sync-master-ts">{wiredResults.masterTsUs ?? '—'}</p>

          <h3>Time difference</h3>
          <table className="time-sync-delta-table">
            <thead>
              <tr>
                <th>Slave</th>
                <th>COM</th>
                <th>Slave at edge (T0)</th>
                <th>Δ (slave − master)</th>
              </tr>
            </thead>
            <tbody>
              {!wiredResults.row ? (
                <tr>
                  <td colSpan={4} className="muted">
                    Select a slave and press Sync now
                  </td>
                </tr>
              ) : (
                <tr>
                  <td>{wiredResults.row.deviceCode}</td>
                  <td>{wiredResults.row.comPath}</td>
                  <td>{wiredResults.row.slaveTsUs ?? (wiredBusy ? '…' : '—')}</td>
                  <td>{wiredResults.row.delta}</td>
                </tr>
              )}
            </tbody>
          </table>

          {wiredCommit && (
            <div className="time-sync-commit">
              <strong>Clock adjusted (selected slave)</strong>
              <div>
                sync_id={num(wiredCommit, 'sync_id')} offset_us={num(wiredCommit, 'offset_us')}
              </div>
            </div>
          )}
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
