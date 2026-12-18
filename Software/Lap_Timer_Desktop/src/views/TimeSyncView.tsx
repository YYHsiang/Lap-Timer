import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DriftChart } from '@/components/DriftChart'
import { SamplingCountdownModal, type SampleModalPhase } from '@/components/SamplingCountdownModal'
import { TimeSyncTopology } from '@/components/TimeSyncTopology'
import {
  computeDriftFitStats,
  formatDriftRate1000,
  slopeToRate1000
} from '@/lib/driftFitStats'
import { deltaTsUs, deltaUsNumber, formatDurationUs } from '@/lib/lapTimerTime'
import {
  buildPcTimeSet,
  exchangeTimeCommand,
  formatAckDelta,
  formatPcClock
} from '@/lib/pcTimeSync'
import {
  deriveLoraConnected,
  deriveSerialConnected,
  isSyntheticDeviceCode,
  useAppStore,
  type Device,
  type NdjsonEvent
} from '@/store/appStore'

function num(evt: NdjsonEvent, key: string): number | undefined {
  const v = evt[key]
  return typeof v === 'number' ? v : undefined
}

function str(evt: NdjsonEvent, key: string): string | undefined {
  const v = evt[key]
  return typeof v === 'string' ? v : undefined
}

function slaveLinkPills(
  device: Device,
  connectedPaths: string[],
  now: number,
  intervalMs: number
): { usb: boolean; lora: boolean } {
  return {
    usb: deriveSerialConnected(device, connectedPaths),
    lora: deriveLoraConnected(device, now, intervalMs)
  }
}

type TsDomain = 'raw' | 'compensated'

function findEdgeTsUs(
  slice: NdjsonEvent[],
  role: 'master' | 'slave',
  opts?: { comPath?: string; idx?: number; domain?: TsDomain }
): string | undefined {
  const preferRaw = opts?.domain === 'raw'
  for (let i = slice.length - 1; i >= 0; i--) {
    const e = slice[i]
    if (str(e, 'evt') !== 'sync_gpio_edge' || str(e, 'role') !== role) continue
    if (opts?.comPath != null && str(e, 'comPath') !== opts.comPath) continue
    if (opts?.idx != null && num(e, 'idx') !== opts.idx) continue
    if (preferRaw) {
      const raw = str(e, 'ts_us_raw')
      if (raw) return raw
      // Old firmware: only ts_us present (may be raw or compensated depending on version).
      const ts = str(e, 'ts_us')
      if (ts) return ts
    } else {
      const ts = str(e, 'ts_us')
      if (ts) return ts
    }
  }
  return undefined
}

function findSlaveSyncAck(slice: NdjsonEvent[], devAddr: number | undefined): NdjsonEvent | undefined {
  if (devAddr == null) {
    return undefined
  }
  for (let i = slice.length - 1; i >= 0; i--) {
    const e = slice[i]
    if (str(e, 'evt') === 'sync_ack' && num(e, 'dev_addr') === devAddr) {
      return e
    }
  }
  return undefined
}

function wiredSlavesSettled(slice: NdjsonEvent[], slaves: Device[], connectedPaths: string[]): boolean {
  if (slaves.length === 0) {
    return true
  }
  return slaves.every((d) => {
    const com = d.comPath
    const portOpen = Boolean(com && connectedPaths.includes(com))
    if (portOpen && com) {
      return Boolean(
        findEdgeTsUs(slice, 'slave', { comPath: com, idx: 0 }) ??
          findEdgeTsUs(slice, 'slave', { comPath: com })
      )
    }
    return findSlaveSyncAck(slice, d.devAddr) != null
  })
}

function findEdgeTsDomain(
  slice: NdjsonEvent[],
  role: 'master' | 'slave',
  opts?: { comPath?: string; domain?: TsDomain }
): TsDomain | undefined {
  for (let i = slice.length - 1; i >= 0; i--) {
    const e = slice[i]
    if (str(e, 'evt') !== 'sync_gpio_edge' || str(e, 'role') !== role) continue
    if (opts?.comPath != null && str(e, 'comPath') !== opts.comPath) continue
    if (opts?.domain === 'raw') {
      if (str(e, 'ts_us_raw') || str(e, 'ts_us')) {
        return 'raw'
      }
      continue
    }
    if (str(e, 'ts_us')) {
      return 'compensated'
    }
    const d = str(e, 'ts_domain')
    if (d === 'compensated' || d === 'raw') {
      return d
    }
  }
  return undefined
}

function StampDomainNote({ domain, context }: { domain: 'raw' | 'compensated'; context: 'test' | 'wired' | 'drift' }) {
  const label = domain === 'compensated' ? 'compensated' : 'raw'
  const detail =
    context === 'test'
      ? 'Test edges use drift-corrected wall time (ts_us). After a successful apply, Δ should stay flat.'
      : context === 'drift'
        ? 'Drift measuring uses raw wall time (ts_us_raw) so the fit is not mixed with stored compensation.'
        : 'Wired burst T0 uses raw wall time so offset sync is not mixed with drift.'
  return (
    <p className="muted time-sync-stamp-note">
      Timestamps: <span className={`time-sync-stamp-domain is-${domain}`}>{label}</span>
      {' — '}
      {detail}
    </p>
  )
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

async function waitForSlaveEvent(
  slavePath: string,
  runStart: number,
  droppedAtRunStart: number,
  timeoutMs: number,
  match: (e: NdjsonEvent) => boolean
): Promise<NdjsonEvent | undefined> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const st = useAppStore.getState()
    const slice = runEventSlice(st.events, runStart, droppedAtRunStart, st.eventsDroppedTotal)
    const hit = slice.find((e) => {
      const com = str(e, 'comPath')
      if (com && com !== slavePath) {
        return false
      }
      return match(e)
    })
    if (hit) {
      return hit
    }
    await new Promise((r) => window.setTimeout(r, 50))
  }
  return undefined
}

/** Arm slaves first, then Master, then pulse — one user action, pin 33 edge. */
async function runWiredTestPulse(masterPath: string, slavePaths: string[]) {
  for (const path of slavePaths) {
    await window.lapTimer.serial.writeLine(path, 'sync gpio arm test')
  }
  await window.lapTimer.serial.writeLine(masterPath, 'sync gpio arm test')
  await window.lapTimer.serial.writeLine(masterPath, 'sync gpio fire once')
}

async function runWiredBurstSync(masterPath: string) {
  await window.lapTimer.serial.writeLine(masterPath, 'sync gpio fire')
}

function masterPendingDrift(events: NdjsonEvent[], masterPath: string): number | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (str(e, 'comPath') !== masterPath) {
      continue
    }
    const evt = str(e, 'evt')
    if (evt === 'sync_drift_applied' && e.valid === false) {
      return undefined
    }
    if (evt === 'sync_drift_pending') {
      return num(e, 'rate_1000')
    }
  }
  return undefined
}

type SyncMethod = 'wired' | 'test' | 'pc'

function pcFailText(reason: string): string {
  if (reason === 'master_only') {
    return 'Only the master can set the clock from the PC.'
  }
  if (reason === 'timeout') {
    return 'No reply from the master.'
  }
  if (reason === 'bad_us') {
    return 'Master rejected the time.'
  }
  if (reason === 'time_error') {
    return 'Master clock is not valid.'
  }
  return reason
}

type WiredMode = 'sync_only' | 'sync_drift'

type SamplingPreset = 'quick' | 'precise'

type DriftComp = {
  rate1000: number
  from: 'sync_commit' | 'sync_drift_applied' | 'query'
}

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
  const setSamplingSessionActive = useAppStore((s) => s.setSamplingSessionActive)
  const samplingSessionActive = useAppStore((s) => s.samplingSessionActive)

  const masterDevice = devices.find((d) => d.deviceCode === masterDeviceCode)
  const masterPath =
    masterDevice?.comPath && connectedPaths.includes(masterDevice.comPath)
      ? masterDevice.comPath
      : undefined

  const linkIntervalMs = useAppStore((s) => s.appSettings.linkCheckIntervalMs)
  const [linkNow, setLinkNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setLinkNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  const connectedSlaves = useMemo(() => {
    return devices.filter((d) => d.role === 'slave' && !isSyntheticDeviceCode(d.deviceCode))
  }, [devices])

  const [method, setMethod] = useState<SyncMethod>('test')
  const [pcNow, setPcNow] = useState(() => new Date())
  const [pcBusy, setPcBusy] = useState(false)
  const pcBusyRef = useRef(false)
  const [masterClock, setMasterClock] = useState<string | undefined>()
  const [pcError, setPcError] = useState<string | undefined>()
  const [pcAck, setPcAck] = useState<{ sent: string; ack: string; delta: string } | undefined>()
  const [wiredMode, setWiredMode] = useState<WiredMode>('sync_only')
  const [samplingPreset, setSamplingPreset] = useState<SamplingPreset>('quick')
  const [preciseMinutes, setPreciseMinutes] = useState<10 | 15 | 20>(15)
  const [driftCompensationByDevice, setDriftCompensationByDevice] = useState<
    Record<string, DriftComp>
  >({})
  const [sampleModalOpen, setSampleModalOpen] = useState(false)
  const [sampleModalPhase, setSampleModalPhase] = useState<SampleModalPhase>('measuring')
  const [sampleRemainingMs, setSampleRemainingMs] = useState(0)
  /** Bumps when a measuring deadline is armed so the tick effect restarts (refs alone do not). */
  const [measureTickGen, setMeasureTickGen] = useState(0)
  const sampleDeadlineRef = useRef(0)
  const sampleTickRef = useRef<number | null>(null)
  const driftEventCursorRef = useRef(0)
  const driftQueryPendingRef = useRef<Set<string>>(new Set())
  const driftQueriedPathsRef = useRef<Set<string>>(new Set())
  const wiredDriftActiveRef = useRef(false)
  const methodRef = useRef(method)
  const wiredModeRef = useRef(wiredMode)
  /** Test is multi-select. Wired keeps a single slave card. */
  const [selectedSlaveCodes, setSelectedSlaveCodes] = useState<string[]>([])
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
  const skipFirstDriftSampleRef = useRef(false)
  const prevPulsePhaseRef = useRef<PulsePhase>('idle')
  const onSendPulseRef = useRef<() => Promise<void>>(async () => {})

  // Test and Wired share this roster. Test defaults to all. Wired keeps one.
  useEffect(() => {
    setSelectedSlaveCodes((prev) => {
      const live = connectedSlaves.map((d) => d.deviceCode)
      const liveSet = new Set(live)
      const pruned = prev.filter((c) => liveSet.has(c))
      const cap = (codes: string[]) =>
        method === 'wired' && codes.length > 1 ? codes.slice(0, 1) : codes
      if (pruned.length > 0) {
        const next = cap(pruned)
        if (next.length === prev.length && next.every((c, i) => c === prev[i])) {
          return prev
        }
        return next
      }
      const fallback = method === 'wired' ? live.slice(0, 1) : live
      if (fallback.length === prev.length && fallback.every((c, i) => c === prev[i])) {
        return prev
      }
      return fallback
    })
  }, [connectedSlaves, method])

  const selectedSlaves = useMemo(() => {
    const set = new Set(selectedSlaveCodes)
    return connectedSlaves.filter((d) => set.has(d.deviceCode))
  }, [connectedSlaves, selectedSlaveCodes])

  const selectedSlavePaths = useMemo(
    () => selectedSlaves.map((d) => d.comPath).filter(Boolean) as string[],
    [selectedSlaves]
  )

  const toggleSlaveSelection = useCallback(
    (code: string) => {
      setSelectedSlaveCodes((prev) => {
        if (method === 'wired') {
          return [code]
        }
        if (prev.includes(code)) {
          return prev.filter((c) => c !== code)
        }
        return [...prev, code]
      })
    },
    [method]
  )

  const samplingDurationMs = useMemo(
    () => (samplingPreset === 'quick' ? 180000 : preciseMinutes * 60000),
    [samplingPreset, preciseMinutes]
  )

  const effectiveIntervalSec = useMemo(() => {
    if (method === 'wired' && wiredMode === 'sync_drift') {
      return 3
    }
    return intervalSec
  }, [method, wiredMode, intervalSec])

  const presetLabel = useMemo(() => {
    return samplingPreset === 'quick' ? 'Quick (3 min)' : `Precise (${preciseMinutes} min)`
  }, [samplingPreset, preciseMinutes])

  const comPathToDeviceCode = useMemo(() => {
    const map = new Map<string, string>()
    for (const d of devices) {
      if (d.comPath) {
        map.set(d.comPath, d.deviceCode)
      }
    }
    return map
  }, [devices])

  const expectedTestPaths = useMemo(() => {
    return masterPath ? [masterPath, ...selectedSlavePaths] : selectedSlavePaths
  }, [masterPath, selectedSlavePaths])

  const expectedSlavePaths = selectedSlavePaths

  const expectedWiredPaths = useMemo(() => {
    const paths = [...selectedSlavePaths]
    if (masterPath) paths.push(masterPath)
    return paths
  }, [selectedSlavePaths, masterPath])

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
    // Drift Mode 2 measuring uses Test pulses but plots raw; Test tab uses compensated.
    const domain: TsDomain =
      method === 'wired' && wiredMode === 'sync_drift' ? 'raw' : 'compensated'
    const masterTsUs = findEdgeTsUs(slice, 'master', { domain })
    const masterTsDomain = findEdgeTsDomain(slice, 'master', { domain })

    const rows = selectedSlaves.map((d) => {
      const com = d.comPath ?? ''
      const slaveTsUs = com ? findEdgeTsUs(slice, 'slave', { comPath: com, domain }) : undefined
      const slaveTsDomain = com
        ? findEdgeTsDomain(slice, 'slave', { comPath: com, domain })
        : undefined
      const delta =
        masterTsUs && slaveTsUs ? (deltaTsUs(slaveTsUs, masterTsUs) ?? '—') : undefined
      return {
        deviceCode: d.deviceCode,
        comPath: com,
        slaveTsUs,
        slaveTsDomain,
        delta: delta ?? '—'
      }
    })

    return { masterTsUs, masterTsDomain, rows, stampDomain: domain }
  }, [events, selectedSlaves, testEpoch, eventsDroppedTotal, method, wiredMode])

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
    return selectedSlaves.map((d, i) => ({
      deviceCode: d.deviceCode,
      points: driftSeriesBySlave[d.deviceCode] ?? [],
      color: DRIFT_COLORS[i % DRIFT_COLORS.length]
    }))
  }, [selectedSlaves, driftSeriesBySlave])

  const modalStatsLine = useMemo(() => {
    if (selectedSlaves.length === 0) {
      return ''
    }
    return selectedSlaves
      .map((d) => {
        const points = driftSeriesBySlave[d.deviceCode] ?? []
        const stats = computeDriftFitStats(points, effectiveIntervalSec)
        if (!stats) {
          return `${d.deviceCode}: collecting…`
        }
        const rate = formatDriftRate1000(slopeToRate1000(stats.slope))
        const se = (stats.slopeSe / 1000).toFixed(3)
        return `${d.deviceCode}: ${rate} ± ${se} µs/s (n=${stats.total})`
      })
      .join(' · ')
  }, [selectedSlaves, driftSeriesBySlave, effectiveIntervalSec])

  const renderCompensationCell = useCallback(
    (deviceCode: string) => {
      const comp = driftCompensationByDevice[deviceCode]
      if (!comp) {
        return '—'
      }
      return (
        <span className="time-sync-drift-badge-wrap">
          <span className="time-sync-drift-badge">{formatDriftRate1000(comp.rate1000)}</span>
          {comp.from !== 'sync_commit' ? (
            <span className="time-sync-drift-badge-sub"> (SD)</span>
          ) : null}
        </span>
      )
    },
    [driftCompensationByDevice]
  )

  const canRunTest = Boolean(masterPath && expectedSlavePaths.length > 0)

  const endSamplingSession = useCallback(() => {
    setSampleModalOpen(false)
    setSampleModalPhase('measuring')
    setSamplingSessionActive(false)
    sampleDeadlineRef.current = 0
    skipFirstDriftSampleRef.current = false
    if (sampleTickRef.current != null) {
      window.clearInterval(sampleTickRef.current)
      sampleTickRef.current = null
    }
  }, [setSamplingSessionActive])

  const stopContinuousPulses = useCallback(() => {
    continuousOnRef.current = false
    setContinuousOn(false)
    if (nextPulseTimerRef.current != null) {
      window.clearTimeout(nextPulseTimerRef.current)
      nextPulseTimerRef.current = null
    }
  }, [])

  const openDriftSamplingModal = useCallback(() => {
    skipFirstDriftSampleRef.current = true
    // Arm deadline immediately so the countdown ticks while offset sync finishes.
    const deadline = Date.now() + samplingDurationMs
    sampleDeadlineRef.current = deadline
    setSampleRemainingMs(samplingDurationMs)
    setMeasureTickGen((n) => n + 1)
    setSampleModalPhase('measuring')
    setSampleModalOpen(true)
    setSamplingSessionActive(true)
    wiredDriftActiveRef.current = true
  }, [samplingDurationMs, setSamplingSessionActive])

  const startContinuousSampling = useCallback((opts?: { openModal?: boolean }) => {
    const alreadyOn = continuousOnRef.current
    continuousOnRef.current = true
    setContinuousOn(true)
    if (!alreadyOn) {
      continuousStartMsRef.current = Date.now()
      continuousKickRef.current = true
    }
    const methodNow = methodRef.current
    const modeNow = wiredModeRef.current
    const inWiredDrift = methodNow === 'wired' && modeNow === 'sync_drift'
    const wantModal = opts?.openModal !== false && inWiredDrift
    if (wantModal) {
      skipFirstDriftSampleRef.current = true
      const deadline = Date.now() + samplingDurationMs
      sampleDeadlineRef.current = deadline
      setSampleRemainingMs(samplingDurationMs)
      setMeasureTickGen((n) => n + 1)
      setSampleModalPhase('measuring')
      setSampleModalOpen(true)
      setSamplingSessionActive(true)
      wiredDriftActiveRef.current = true
    } else if (inWiredDrift && sampleDeadlineRef.current <= 0) {
      // Fallback if modal was opened without a deadline.
      skipFirstDriftSampleRef.current = true
      const deadline = Date.now() + samplingDurationMs
      sampleDeadlineRef.current = deadline
      setSampleRemainingMs(samplingDurationMs)
      setMeasureTickGen((n) => n + 1)
    }
  }, [samplingDurationMs, setSamplingSessionActive])

  const stopContinuousSampling = useCallback(() => {
    stopContinuousPulses()
    wiredDriftActiveRef.current = false
    endSamplingSession()
  }, [stopContinuousPulses, endSamplingSession])

  const finishMeasuringToReview = useCallback(() => {
    stopContinuousPulses()
    sampleDeadlineRef.current = 0
    if (sampleTickRef.current != null) {
      window.clearInterval(sampleTickRef.current)
      sampleTickRef.current = null
    }
    setSampleModalPhase('review')
    setSamplingSessionActive(true)
  }, [stopContinuousPulses, setSamplingSessionActive])

  const cancelSamplingSession = useCallback(() => {
    setDriftSeriesBySlave({})
    setHiddenSeries(new Set())
    stopContinuousSampling()
  }, [stopContinuousSampling])

  const discardReviewSession = useCallback(() => {
    setDriftSeriesBySlave({})
    setHiddenSeries(new Set())
    wiredDriftActiveRef.current = false
    endSamplingSession()
  }, [endSamplingSession])

  const handleContinuousToggle = useCallback(() => {
    if (continuousOnRef.current) {
      stopContinuousSampling()
    } else {
      startContinuousSampling()
    }
  }, [startContinuousSampling, stopContinuousSampling])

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
      findEdgeTsUs(slice, 'master', { idx: 0, domain: 'raw' }) ??
      findEdgeTsUs(slice, 'master', { domain: 'raw' })
    const masterTsDomain = findEdgeTsDomain(slice, 'master', { domain: 'raw' })
    const rows = selectedSlaves.map((d) => {
      const com = d.comPath ?? ''
      const slaveTsUs = com
        ? findEdgeTsUs(slice, 'slave', { comPath: com, idx: 0, domain: 'raw' }) ??
          findEdgeTsUs(slice, 'slave', { comPath: com, domain: 'raw' })
        : undefined
      const slaveTsDomain = com
        ? findEdgeTsDomain(slice, 'slave', { comPath: com, domain: 'raw' })
        : undefined
      const ackOffset = num(findSlaveSyncAck(slice, d.devAddr) ?? {}, 'offset_us')
      const delta =
        masterTsUs && slaveTsUs
          ? (deltaTsUs(slaveTsUs, masterTsUs) ?? '—')
          : ackOffset != null
            ? formatDurationUs(BigInt(Math.trunc(-ackOffset)))
            : '—'
      return {
        deviceCode: d.deviceCode,
        comPath: com,
        slaveTsUs,
        slaveTsDomain,
        delta
      }
    })
    return { masterTsUs, masterTsDomain, rows }
  }, [events, selectedSlaves, wiredEpoch, eventsDroppedTotal])

  const wiredSubtitle = useMemo(() => {
    const slice = wiredRunEvents
    const armed = new Set<string>()
    let masterBurstDone = false
    const slaveBurstDone = new Set<string>()
    for (const e of slice) {
      const evt = str(e, 'evt')
      const com = str(e, 'comPath')
      if (evt === 'sync_gpio_arm' && com) {
        armed.add(com)
      }
      if (evt === 'sync_gpio_burst_done') {
        if (str(e, 'role') === 'master') masterBurstDone = true
        if (str(e, 'role') === 'slave' && com && selectedSlavePaths.includes(com)) {
          slaveBurstDone.add(com)
        }
      }
    }
    if (wiredPhase === 'arming') {
      return `${armed.size}/${expectedWiredPaths.length} armed`
    }
    if (wiredPhase === 'waiting') {
      const burstParts: string[] = []
      if (masterBurstDone) burstParts.push('master')
      if (slaveBurstDone.size > 0) {
        burstParts.push(`${slaveBurstDone.size}/${selectedSlavePaths.length} slave`)
      }
      if (burstParts.length > 0) {
        return `burst: ${burstParts.join('/')} done`
      }
      const slavesWithT0 = wiredResults.rows.filter((r) => r.slaveTsUs).length
      if (wiredResults.masterTsUs && slavesWithT0 > 0) {
        return `T0 ${slavesWithT0}/${selectedSlavePaths.length}`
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
    selectedSlavePaths,
    wiredResults.masterTsUs,
    wiredResults.rows
  ])

  const wiredBusy = wiredPhase === 'arming' || wiredPhase === 'waiting'

  const wiredCommit = useMemo(() => {
    const droppedSince = eventsDroppedTotal - wiredRunStartDroppedRef.current
    const start = Math.max(0, wiredRunStartRef.current - droppedSince)
    const pathSet = new Set(selectedSlavePaths)
    const slaveAddrs = new Set(
      selectedSlaves.map((d) => d.devAddr).filter((a): a is number => a != null)
    )
    for (let i = events.length - 1; i >= start; i--) {
      const e = events[i]
      const evt = str(e, 'evt')
      if (evt === 'sync_ack') {
        const addr = num(e, 'dev_addr')
        if (addr != null && slaveAddrs.has(addr)) {
          return e
        }
        continue
      }
      if (evt !== 'sync_commit') continue
      const com = str(e, 'comPath')
      if (pathSet.size > 0 && com && !pathSet.has(com)) continue
      return e
    }
    return undefined
  }, [events, wiredEpoch, selectedSlavePaths, selectedSlaves, eventsDroppedTotal])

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
      if (sampleTickRef.current != null) {
        window.clearInterval(sampleTickRef.current)
      }
      setSamplingSessionActive(false)
    }
  }, [setSamplingSessionActive])

  useEffect(() => {
    continuousOnRef.current = continuousOn
  }, [continuousOn])

  useEffect(() => {
    methodRef.current = method
  }, [method])

  useEffect(() => {
    wiredModeRef.current = wiredMode
  }, [wiredMode])

  useEffect(() => {
    const inWiredDrift = method === 'wired' && wiredMode === 'sync_drift'
    // Only stop when leaving Mode 2 — sampling starts from Measure drift button
    if (!inWiredDrift && wiredDriftActiveRef.current) {
      stopContinuousSampling()
    }
  }, [method, wiredMode, stopContinuousSampling])

  useEffect(() => {
    if (!sampleModalOpen || sampleModalPhase !== 'measuring' || sampleDeadlineRef.current <= 0) {
      return
    }
    const tick = () => {
      const rem = Math.max(0, sampleDeadlineRef.current - Date.now())
      setSampleRemainingMs(rem)
      if (rem <= 0) {
        finishMeasuringToReview()
      }
    }
    tick()
    sampleTickRef.current = window.setInterval(tick, 250)
    return () => {
      if (sampleTickRef.current != null) {
        window.clearInterval(sampleTickRef.current)
        sampleTickRef.current = null
      }
    }
  }, [sampleModalOpen, sampleModalPhase, measureTickGen, finishMeasuringToReview])

  const connectedSlavePathKey = useMemo(() => {
    return expectedSlavePaths.slice().sort().join('|')
  }, [expectedSlavePaths])

  useEffect(() => {
    const live = new Set(expectedSlavePaths)
    for (const path of [...driftQueriedPathsRef.current]) {
      if (!live.has(path)) {
        driftQueriedPathsRef.current.delete(path)
        driftQueryPendingRef.current.delete(path)
      }
    }
    for (const path of live) {
      // Wait until COM→device mapping exists so the reply can update the table.
      if (!comPathToDeviceCode.get(path)) {
        continue
      }
      if (driftQueriedPathsRef.current.has(path) || driftQueryPendingRef.current.has(path)) {
        continue
      }
      driftQueriedPathsRef.current.add(path)
      driftQueryPendingRef.current.add(path)
      void window.lapTimer.serial.writeLine(path, 'sync drift')
    }
  }, [connectedSlavePathKey, expectedSlavePaths, comPathToDeviceCode])

  useEffect(() => {
    const start = driftEventCursorRef.current
    if (start >= events.length) {
      return
    }
    for (let i = start; i < events.length; i++) {
      const e = events[i]
      const evt = str(e, 'evt')
      if (evt !== 'sync_commit' && evt !== 'sync_drift_applied') {
        continue
      }
      const com = str(e, 'comPath')
      let code = com ? comPathToDeviceCode.get(com) : undefined
      if (!code) {
        code = str(e, 'device_code')
      }
      if (!code) {
        // Mapping not ready yet — retry this event on the next store update.
        driftEventCursorRef.current = i
        return
      }
      if (evt === 'sync_commit') {
        const rate = num(e, 'drift_rate_1000')
        if (rate != null) {
          setDriftCompensationByDevice((prev) => ({
            ...prev,
            [code]: { rate1000: rate, from: 'sync_commit' }
          }))
        }
      }
      if (evt === 'sync_drift_applied') {
        const valid = e.valid
        if (valid === false) {
          setDriftCompensationByDevice((prev) => {
            const next = { ...prev }
            delete next[code]
            return next
          })
          if (com) {
            driftQueryPendingRef.current.delete(com)
          }
        } else {
          const rate = num(e, 'drift_rate_1000')
          if (rate != null && rate !== 0) {
            const fromQuery = com != null && driftQueryPendingRef.current.has(com)
            if (fromQuery && com) {
              driftQueryPendingRef.current.delete(com)
            }
            setDriftCompensationByDevice((prev) => ({
              ...prev,
              [code]: { rate1000: rate, from: fromQuery ? 'query' : 'sync_drift_applied' }
            }))
          } else if (com) {
            driftQueryPendingRef.current.delete(com)
          }
        }
      }
    }
    driftEventCursorRef.current = events.length
  }, [events, comPathToDeviceCode])

  const onWiredSyncNow = useCallback(async () => {
    if (!masterPath) {
      return
    }
    wiredRunStartRef.current = events.length
    wiredRunStartDroppedRef.current = eventsDroppedTotal
    const watchStart = events.length
    const watchDropped = eventsDroppedTotal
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
    const slavePath = selectedSlavePaths[0]
    const slavePortOpen = Boolean(slavePath && connectedPaths.includes(slavePath))
    await runWiredBurstSync(masterPath)
    wiredFireAtRef.current = Date.now()
    if (!slavePath || !slavePortOpen) {
      return
    }
    const masterEdge = await waitForSlaveEvent(masterPath, watchStart, watchDropped, 8000, (e) => {
      return (
        str(e, 'evt') === 'sync_gpio_edge' &&
        str(e, 'role') === 'master' &&
        num(e, 'idx') === 0 &&
        Boolean(str(e, 'epoch_us'))
      )
    })
    const epoch = masterEdge ? str(masterEdge, 'epoch_us') : undefined
    if (!epoch) {
      return
    }
    await waitForSlaveEvent(slavePath, watchStart, watchDropped, 8000, (e) => {
      return str(e, 'evt') === 'sync_gpio_burst_done' && str(e, 'role') === 'slave'
    })
    const drift = masterPendingDrift(useAppStore.getState().events, masterPath)
    const cmd = drift == null ? `sync time ${epoch}` : `sync time ${epoch} ${drift}`
    await window.lapTimer.serial.writeLine(slavePath, cmd)
    await waitForSlaveEvent(
      slavePath,
      watchStart,
      watchDropped,
      8000,
      (e) => str(e, 'evt') === 'sync_commit'
    )
  }, [masterPath, selectedSlavePaths, connectedPaths, events.length, eventsDroppedTotal])

  const onWiredSyncWithDrift = useCallback(async () => {
    if (!masterPath || selectedSlavePaths.length === 0 || selectedSlaves.length === 0) {
      return
    }

    setDriftSeriesBySlave({})
    setHiddenSeries(new Set())
    openDriftSamplingModal()

    // Clear stale compensation before measuring raw Δ on all selected slaves.
    for (const path of selectedSlavePaths) {
      await window.lapTimer.serial.writeLine(path, 'sync drift clear')
      const clearStart = useAppStore.getState().events.length
      const clearDropped = useAppStore.getState().eventsDroppedTotal
      await waitForSlaveEvent(path, clearStart, clearDropped, 1500, (e) => {
        return str(e, 'evt') === 'sync_drift_applied' && e.valid === false
      })
    }

    await new Promise((r) => window.setTimeout(r, 50))
    startContinuousSampling({ openModal: false })
  }, [
    masterPath,
    selectedSlavePaths,
    selectedSlaves,
    openDriftSamplingModal,
    startContinuousSampling
  ])

  const applyCompensationFromReview = useCallback(async () => {
    if (!masterPath || selectedSlaves.length === 0) {
      return
    }

    const fits: {
      deviceCode: string
      path: string
      rate1000: number
      stats: NonNullable<ReturnType<typeof computeDriftFitStats>>
    }[] = []
    for (const slave of selectedSlaves) {
      if (!slave.comPath) continue
      const points = driftSeriesBySlave[slave.deviceCode] ?? []
      const stats = computeDriftFitStats(points, effectiveIntervalSec)
      if (!stats) continue
      fits.push({
        deviceCode: slave.deviceCode,
        path: slave.comPath,
        rate1000: slopeToRate1000(stats.slope),
        stats
      })
    }
    if (fits.length === 0) {
      window.alert('No drift samples to apply.')
      return
    }

    const weak = fits.find((f) => {
      if (samplingPreset === 'precise' && !f.stats.ready3dp) return true
      if (samplingPreset === 'quick' && !f.stats.readyQuick && f.stats.total < 50) return true
      return false
    })
    if (weak) {
      const ok = window.confirm(
        samplingPreset === 'precise'
          ? `Precise quality not met for ${weak.deviceCode} (n=${weak.stats.total}, SE=${weak.stats.slopeSe.toFixed(4)} µs/s). Apply anyway?`
          : `Only ${weak.stats.total} samples on ${weak.deviceCode} (n≥50 recommended). Apply anyway?`
      )
      if (!ok) {
        return
      }
    }

    setSampleModalPhase('applying')

    let anyOk = false
    for (const fit of fits) {
      const usbWatchStart = useAppStore.getState().events.length
      const usbDropped = useAppStore.getState().eventsDroppedTotal
      await window.lapTimer.serial.writeLine(fit.path, `sync drift set ${fit.rate1000}`)
      const usbApplied = await waitForSlaveEvent(
        fit.path,
        usbWatchStart,
        usbDropped,
        2000,
        (e) => str(e, 'evt') === 'sync_drift_applied' && e.valid !== false
      )
      const appliedRate = usbApplied ? num(usbApplied, 'drift_rate_1000') : undefined
      if (appliedRate != null) {
        anyOk = true
        setDriftCompensationByDevice((prev) => ({
          ...prev,
          [fit.deviceCode]: {
            rate1000: appliedRate,
            from: 'sync_drift_applied'
          }
        }))
      }
    }

    if (anyOk) {
      setSampleModalPhase('success')
      wiredDriftActiveRef.current = false
    } else {
      window.alert('No slave ACK for drift apply — check USB serial.')
      setSampleModalPhase('review')
    }
  }, [
    masterPath,
    selectedSlaves,
    driftSeriesBySlave,
    effectiveIntervalSec,
    samplingPreset
  ])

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
    const allSlavesHaveT0 = wiredSlavesSettled(slice, selectedSlaves, connectedPaths)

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
      if (masterT0 && allSlavesHaveT0) {
        settlePulsePhase(setWiredPhase, 'complete')
        return
      }

      const fireTime = wiredFireAtRef.current
      if (fireTime > 0 && Date.now() - fireTime > 3500) {
        settlePulsePhase(setWiredPhase, !masterT0 ? 'error' : 'partial')
      }
    }
  }, [events, wiredPhase, expectedWiredPaths, selectedSlavePaths, selectedSlaves, connectedPaths, masterPath, eventsDroppedTotal])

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
      const allSlavesHaveT0 = wiredSlavesSettled(slice, selectedSlaves, connectedPaths)
      if (masterT0 && allSlavesHaveT0) {
        return
      }
      settlePulsePhase(setWiredPhase, !masterT0 ? 'error' : 'partial')
    }, 250)
    return () => window.clearInterval(id)
  }, [wiredPhase, events, selectedSlaves, connectedPaths, eventsDroppedTotal])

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
      if (skipFirstDriftSampleRef.current) {
        skipFirstDriftSampleRef.current = false
        // Re-anchor t=0 so the first kept point is not shifted by the discarded pulse.
        continuousStartMsRef.current = Date.now()
      } else {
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
      }, effectiveIntervalSec * 1000)
    }
  }, [pulsePhase, effectiveIntervalSec, testResults])

  useEffect(() => {
    if (method !== 'pc') {
      return
    }
    setPcNow(new Date())
    const id = window.setInterval(() => setPcNow(new Date()), 100)
    return () => window.clearInterval(id)
  }, [method])

  useEffect(() => {
    setMasterClock(undefined)
    setPcError(undefined)
    setPcAck(undefined)
  }, [masterPath])

  const onSyncFromPc = useCallback(async () => {
    if (!masterPath || pcBusyRef.current) {
      return
    }
    const { cmd, sentTsUs } = buildPcTimeSet(new Date())
    pcBusyRef.current = true
    setPcBusy(true)
    setPcError(undefined)
    setPcAck(undefined)
    const ack = await exchangeTimeCommand(masterPath, cmd)
    pcBusyRef.current = false
    setPcBusy(false)
    if (!ack.ok) {
      setPcError(pcFailText(ack.reason))
      return
    }
    const shown = ack.tsUs ?? ack.wall ?? '—'
    setMasterClock(shown)
    setPcAck({
      sent: sentTsUs,
      ack: shown,
      delta: ack.tsUs ? (formatAckDelta(ack.tsUs, sentTsUs) ?? '—') : '—'
    })
  }, [masterPath])

  const lastCommit = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      if (str(events[i], 'evt') === 'sync_commit') {
        return events[i]
      }
    }
    return undefined
  }, [events])

  return (
    <div className="time-sync-view">
      <section className="time-sync-panel time-sync-chrome">
        <div className="time-sync-chrome-main">
        <h2>Time sync</h2>
        <h3>Master</h3>
        {masterDevice ? (
          <ul className="time-sync-slave-list">
            <li>
              <div className="time-sync-slave time-sync-master-chip">
                <span className="time-sync-slave-code">{masterDevice.deviceCode}</span>
                <span className="time-sync-slave-meta">{masterPath ?? '-'}</span>
                <span className="status-pills time-sync-link-pills">
                  <span className={`status-pill ${masterPath ? 'serial' : 'offline'}`}>USB</span>
                </span>
              </div>
            </li>
          </ul>
        ) : (
          <p className="muted">No master</p>
        )}

        <div className="time-sync-capsule" role="tablist" aria-label="Sync method">
          <button
            type="button"
            role="tab"
            aria-selected={method === 'test'}
            className={method === 'test' ? 'active' : ''}
            disabled={samplingSessionActive}
            onClick={() => setMethod('test')}
          >
            Test
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={method === 'wired'}
            className={method === 'wired' ? 'active' : ''}
            disabled={samplingSessionActive}
            onClick={() => setMethod('wired')}
          >
            Wired
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={method === 'pc'}
            className={method === 'pc' ? 'active' : ''}
            disabled={samplingSessionActive}
            onClick={() => setMethod('pc')}
          >
            PC
          </button>
        </div>

        {method !== 'pc' ? (
          <>
        <p className="muted">
          {method === 'wired' ? 'Select one slave.' : 'Click slaves to multi-select for Test.'}
        </p>
        <h3>
          {method === 'wired'
            ? `Slave${selectedSlaves[0] ? ` ${selectedSlaves[0].deviceCode}` : ''}`
            : `Slaves${selectedSlaves.length > 0 ? ` (${selectedSlaves.length} selected)` : ''}`}
        </h3>
        {connectedSlaves.length === 0 ? (
          <p className="muted">No slaves</p>
        ) : (
          <ul className="time-sync-slave-list">
            {connectedSlaves.map((d) => {
              const selected = selectedSlaveCodes.includes(d.deviceCode)
              const links = slaveLinkPills(d, connectedPaths, linkNow, linkIntervalMs)
              return (
                <li key={d.deviceCode}>
                  <button
                    type="button"
                    className={`time-sync-slave${selected ? ' selected' : ''}`}
                    aria-pressed={selected}
                    onClick={() => toggleSlaveSelection(d.deviceCode)}
                    title={links.usb ? d.comPath : '-'}
                  >
                    <span className="time-sync-slave-code">{d.deviceCode}</span>
                    <span className="time-sync-slave-meta">{links.usb ? d.comPath : '-'}</span>
                    <span className="status-pills time-sync-link-pills">
                      <span className={`status-pill ${links.usb ? 'serial' : 'offline'}`}>USB</span>
                      <span className={`status-pill ${links.lora ? 'lora' : 'offline'}`}>LoRa</span>
                    </span>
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
              {num(lastCommit, 'drift_rate_1000') != null ? (
                <>
                  {' '}
                  drift_rate_1000={num(lastCommit, 'drift_rate_1000')}{' '}
                  drift_anchor_us={str(lastCommit, 'drift_anchor_us')}
                </>
              ) : null}
            </div>
          </div>
        )}
          </>
        ) : null}
        </div>
        <div className="time-sync-topology">
          <TimeSyncTopology method={method} />
        </div>
      </section>

      {method === 'test' ? (
        <section className="time-sync-panel time-sync-test-panel">
          <h2>Test (single wired edge)</h2>
          <p className="muted">
            One click arms selected slaves and Master, then drives pin 33 once. Clocks are not
            adjusted. Deselect any COM slave that is not on the GPIO bus.
          </p>
          <StampDomainNote domain="compensated" context="test" />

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

          <h3>Master at edge (compensated)</h3>
          <p className="time-sync-master-ts">
            {testResults.masterTsUs ?? '—'}
            {testResults.masterTsDomain ? (
              <span className={`time-sync-stamp-domain is-${testResults.masterTsDomain}`}>
                {testResults.masterTsDomain}
              </span>
            ) : null}
          </p>

          <h3>Time difference</h3>
          <table className="time-sync-delta-table">
            <thead>
              <tr>
                <th>Slave</th>
                <th>COM</th>
                <th>Slave at edge (compensated)</th>
                <th>Δ (slave − master)</th>
                <th>Compensation</th>
              </tr>
            </thead>
            <tbody>
              {testResults.rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted">
                    Send pulse to capture LapTimerClock at edge
                  </td>
                </tr>
              ) : (
                testResults.rows.map((r) => (
                  <tr key={r.comPath ?? r.deviceCode}>
                    <td>{r.deviceCode}</td>
                    <td>{r.comPath}</td>
                    <td>
                      {r.slaveTsUs ?? (pulseBusy ? '…' : '—')}
                      {r.slaveTsDomain ? (
                        <span className={`time-sync-stamp-domain is-${r.slaveTsDomain}`}>
                          {r.slaveTsDomain}
                        </span>
                      ) : null}
                    </td>
                    <td>{r.delta}</td>
                    <td>{renderCompensationCell(r.deviceCode)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          <DriftChart
            series={driftChartSeries}
            hiddenSeries={hiddenSeries}
            onToggleSeries={handleToggleSeries}
            intervalSec={effectiveIntervalSec}
            stampDomain="compensated"
          />
          <p className="muted time-sync-stamp-note">
            Clear series to drop older points before verifying a new apply.
          </p>

          <div className="time-sync-actions">
            <button type="button" className="ghost" onClick={clearDriftSeries}>
              Clear series
            </button>
          </div>
        </section>
      ) : method === 'wired' ? (
        <section
          className={`time-sync-panel time-sync-wired-panel${wiredMode === 'sync_drift' ? ' time-sync-test-panel' : ''}`}
        >
          <h2>Wired (GPIO pin 33)</h2>
          {wiredMode === 'sync_only' ? (
            <>
              <p className="muted">
                One click: arm selected slaves + Master, then 8-pulse burst. Master announces
                first-edge <code>T0</code>; each slave fits <code>T0 + i×gap</code> over LoRa.
              </p>
              <StampDomainNote domain="raw" context="wired" />
            </>
          ) : (
            <>
              <p className="muted">
                Measure raw crystal drift with Test pulses, then apply compensation over USB. Use{' '}
                <strong>Sync clocks only</strong> for offset sync.
              </p>
              <StampDomainNote domain="raw" context="drift" />
            </>
          )}
          <p className="muted">
            Target:{' '}
            {selectedSlaves.length > 0
              ? selectedSlaves.map((d) => `${d.deviceCode} (${d.comPath})`).join(', ')
              : 'select one or more slaves'}
          </p>

          <div className="time-sync-mode-seg" role="tablist" aria-label="Wired sync mode">
            <button
              type="button"
              role="tab"
              aria-selected={wiredMode === 'sync_only'}
              className={wiredMode === 'sync_only' ? 'active' : ''}
              disabled={samplingSessionActive}
              onClick={() => setWiredMode('sync_only')}
            >
              Sync clocks only
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={wiredMode === 'sync_drift'}
              className={wiredMode === 'sync_drift' ? 'active' : ''}
              disabled={samplingSessionActive}
              onClick={() => setWiredMode('sync_drift')}
            >
              Drift compensate
            </button>
          </div>

          {wiredMode === 'sync_drift' ? (
            <div className="time-sync-row time-sync-preset-row">
              <span className="time-sync-preset-label">Sampling</span>
              <div className="time-sync-mode-seg time-sync-preset-seg">
                <button
                  type="button"
                  className={samplingPreset === 'quick' ? 'active' : ''}
                  disabled={samplingSessionActive || continuousOn}
                  onClick={() => setSamplingPreset('quick')}
                >
                  Quick (3 min)
                </button>
                <button
                  type="button"
                  className={samplingPreset === 'precise' ? 'active' : ''}
                  disabled={samplingSessionActive || continuousOn}
                  onClick={() => setSamplingPreset('precise')}
                >
                  Precise
                </button>
              </div>
              {samplingPreset === 'precise' ? (
                <label className="time-sync-precise-duration">
                  Duration
                  <select
                    value={preciseMinutes}
                    disabled={samplingSessionActive || continuousOn}
                    onChange={(e) =>
                      setPreciseMinutes(Number(e.target.value) as 10 | 15 | 20)
                    }
                  >
                    <option value={10}>10 min</option>
                    <option value={15}>15 min</option>
                    <option value={20}>20 min</option>
                  </select>
                </label>
              ) : null}
              <span className="muted time-sync-interval-fixed">Interval: 3 s</span>
            </div>
          ) : null}

          {wiredMode === 'sync_only' ? (
            <>
              <SyncStepper phase={wiredPhase} subtitle={wiredSubtitle} />

              <div className="time-sync-actions time-sync-actions-row">
                <button
                  type="button"
                  className={`primary time-sync-pulse-btn${wiredBusy ? ' is-busy' : ''}${wiredPhase === 'complete' ? ' is-done' : ''}`}
                  disabled={!masterPath || wiredBusy}
                  onClick={() => void onWiredSyncNow()}
                >
                  Sync now
                </button>
              </div>

              {(wiredPhase === 'partial' || wiredPhase === 'error') && (
                <p className="time-sync-error">
                  {wiredPhase === 'error'
                    ? 'Master edge missing — check wiring'
                    : 'Some selected slaves did not respond — check wiring'}
                </p>
              )}

              <h3>Master at edge (T0, raw)</h3>
              <p className="time-sync-master-ts">
                {wiredResults.masterTsUs ?? '—'}
                {wiredResults.masterTsDomain ? (
                  <span className={`time-sync-stamp-domain is-${wiredResults.masterTsDomain}`}>
                    {wiredResults.masterTsDomain}
                  </span>
                ) : null}
              </p>

              <h3>Time difference</h3>
              <table className="time-sync-delta-table">
                <thead>
                  <tr>
                    <th>Slave</th>
                    <th>COM</th>
                    <th>Slave at edge (T0, raw)</th>
                    <th>Δ (slave − master)</th>
                    <th>Compensation</th>
                  </tr>
                </thead>
                <tbody>
                  {wiredResults.rows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="muted">
                        Select slaves and press Sync now
                      </td>
                    </tr>
                  ) : (
                    wiredResults.rows.map((row) => (
                      <tr key={row.comPath ?? row.deviceCode}>
                        <td>{row.deviceCode}</td>
                        <td>{row.comPath}</td>
                        <td>
                          {row.slaveTsUs ?? (wiredBusy ? '…' : '—')}
                          {row.slaveTsDomain ? (
                            <span className={`time-sync-stamp-domain is-${row.slaveTsDomain}`}>
                              {row.slaveTsDomain}
                            </span>
                          ) : null}
                        </td>
                        <td>{row.delta}</td>
                        <td>{renderCompensationCell(row.deviceCode)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </>
          ) : (
            <>
              <div className="time-sync-actions time-sync-actions-row">
                <button
                  type="button"
                  className={`primary time-sync-pulse-btn${continuousOn || samplingSessionActive ? ' is-busy' : ''}`}
                  disabled={
                    !masterPath ||
                    selectedSlavePaths.length === 0 ||
                    continuousOn ||
                    samplingSessionActive
                  }
                  onClick={() => void onWiredSyncWithDrift()}
                >
                  Measure drift
                </button>
              </div>

              <DriftChart
                series={driftChartSeries}
                hiddenSeries={hiddenSeries}
                onToggleSeries={handleToggleSeries}
                intervalSec={effectiveIntervalSec}
                stampDomain="raw"
              />
              <div className="time-sync-actions">
                <button type="button" className="ghost" onClick={clearDriftSeries}>
                  Clear series
                </button>
              </div>
            </>
          )}

          {wiredMode === 'sync_only' && wiredCommit ? (
            <p className="muted time-sync-stamp-note">
              Last {str(wiredCommit, 'evt') === 'sync_ack' ? 'sync_ack' : 'sync_commit'}
              {num(wiredCommit, 'drift_rate_1000') != null
                ? ` drift_rate_1000=${num(wiredCommit, 'drift_rate_1000')}`
                : ''}
            </p>
          ) : null}

          {wiredMode === 'sync_only' && wiredCommit ? (
            <div className="time-sync-commit">
              <strong>Clock adjusted (selected slaves)</strong>
              <div>
                sync_id={num(wiredCommit, 'sync_id')} offset_us={num(wiredCommit, 'offset_us')}
                {num(wiredCommit, 'drift_rate_1000') != null ? (
                  <>
                    {' '}
                    drift_rate_1000={num(wiredCommit, 'drift_rate_1000')}{' '}
                    drift_anchor_us={str(wiredCommit, 'drift_anchor_us')}
                  </>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      ) : method === 'pc' ? (
        <section className="time-sync-panel time-sync-pc-panel">
          <h2>Sync from PC</h2>
          <p className="muted">
            Sets the connected master’s clock to this PC’s local time. Slaves follow this clock on
            the next Wired sync.
          </p>
          <h3>PC</h3>
          <p className="time-sync-master-ts">{formatPcClock(pcNow)}</p>
          <h3>Master</h3>
          <p className="time-sync-master-ts">
            {masterPath ? (masterClock ?? '—') : 'not connected'}
          </p>
          <div className="time-sync-actions time-sync-actions-row">
            <button
              type="button"
              className={`primary time-sync-pulse-btn${pcBusy ? ' is-busy' : ''}`}
              disabled={!masterPath || pcBusy}
              onClick={() => void onSyncFromPc()}
            >
              Sync from PC
            </button>
            {!pcBusy && pcAck ? <span className="time-sync-pc-hint is-ok">Synced</span> : null}
            {!pcBusy && pcError ? <span className="time-sync-pc-hint is-fail">Failed</span> : null}
          </div>
          {pcError ? <p className="time-sync-error">{pcError}</p> : null}
          {pcAck ? (
            <>
              <p className="time-sync-master-ts">ACK: {pcAck.ack}</p>
              <p className="muted time-sync-stamp-note">
                Sent {pcAck.sent}. Δ (ACK − sent) {pcAck.delta}. Slaves keep their current clock
                until the next Wired sync.
              </p>
            </>
          ) : null}
        </section>
      ) : null}

      <SamplingCountdownModal
        open={sampleModalOpen}
        phase={sampleModalPhase}
        presetLabel={presetLabel}
        remainingMs={sampleRemainingMs}
        statsLine={modalStatsLine}
        series={driftChartSeries}
        hiddenSeries={hiddenSeries}
        onToggleSeries={handleToggleSeries}
        intervalSec={effectiveIntervalSec}
        stampDomain="raw"
        onCancel={cancelSamplingSession}
        onApply={() => void applyCompensationFromReview()}
        onDiscard={discardReviewSession}
        onSuccessDone={() => {
          wiredDriftActiveRef.current = false
          endSamplingSession()
        }}
      />
    </div>
  )
}
