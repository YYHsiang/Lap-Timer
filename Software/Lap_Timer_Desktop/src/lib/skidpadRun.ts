/** Skidpad run state machine + SS.UUU formatting. */

export type SkidpadPhase =
  | 'idle'
  | 'linking'
  | 'armed'
  | 'lap1'
  | 'lap2'
  | 'lap3'
  | 'lap4'
  | 'finished'

export type SkidpadTimes = {
  right1Ms: number | null
  right2Ms: number | null
  avgRightMs: number | null
  left1Ms: number | null
  left2Ms: number | null
  avgLeftMs: number | null
}

export type SkidpadRunRow = SkidpadTimes & {
  id: number
  /** Flash key for row enter animation. */
  animKey: number
}

export type SkidpadLiveState = {
  phase: SkidpadPhase
  triggerCount: number
  /** Compensated epoch µs of last accepted edge (as bigint string from ts_us parse). */
  lastEdgeUs: bigint | null
  lastAcceptedAtMs: number
  times: SkidpadTimes
  /** Running clock origin for active lap (performance.now ms). */
  lapStartedAtMs: number | null
  /** Wall epoch µs at lap start for delta calc. */
  lapStartEdgeUs: bigint | null
}

export const EMPTY_TIMES: SkidpadTimes = {
  right1Ms: null,
  right2Ms: null,
  avgRightMs: null,
  left1Ms: null,
  left2Ms: null,
  avgLeftMs: null
}

/** Desktop validation: ignore edges closer than this after last accept. */
export const DESKTOP_DEBOUNCE_MS = 100
/** Optional sanity: reject sub-min lap after first trigger (except start). */
export const MIN_LAP_MS = 1500
export const RESET_AFTER_FINISH_MS = 15_000

export function createIdleLive(): SkidpadLiveState {
  return {
    phase: 'idle',
    triggerCount: 0,
    lastEdgeUs: null,
    lastAcceptedAtMs: 0,
    times: { ...EMPTY_TIMES },
    lapStartedAtMs: null,
    lapStartEdgeUs: null
  }
}

/** Format milliseconds as SS.UUU (seconds.milliseconds). Caps display at 99.999. */
export function formatSsUuu(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) {
    return '00.000'
  }
  const totalMs = Math.min(Math.round(ms), 99_999)
  const sec = Math.floor(totalMs / 1000)
  const milli = totalMs % 1000
  return `${String(sec).padStart(2, '0')}.${String(milli).padStart(3, '0')}`
}

/** Parse LapTimerClock `YYYY-MM-DD HH:MM:SS.uuuuuu` → epoch µs. */
export function parseTsUsToEpochUs(s: string): bigint | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{6})$/.exec(s.trim())
  if (!m) {
    return null
  }
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const d = Number(m[3])
  const h = Number(m[4])
  const mi = Number(m[5])
  const sec = Number(m[6])
  const us = Number(m[7])
  const date = new Date(y, mo, d, h, mi, sec)
  return BigInt(date.getTime()) * 1000n + BigInt(us)
}

function deltaMs(fromUs: bigint, toUs: bigint): number {
  const d = toUs - fromUs
  if (d < 0n) {
    return 0
  }
  return Number(d / 1000n)
}

function avgMs(a: number, b: number): number {
  return Math.round((a + b) / 2)
}

export type GateAcceptResult =
  | { ok: false; reason: 'debounce' | 'min_lap' | 'wrong_phase' }
  | { ok: true; state: SkidpadLiveState; finished: boolean; startedNewRun: boolean }

/**
 * Apply one accepted gate edge. When phase is `finished`, the edge resets and becomes trigger 1 of a new run.
 */
export function acceptGateEdge(
  state: SkidpadLiveState,
  edgeUs: bigint,
  nowMs: number
): GateAcceptResult {
  if (state.phase === 'idle' || state.phase === 'linking') {
    return { ok: false, reason: 'wrong_phase' }
  }

  if (state.lastAcceptedAtMs > 0 && nowMs - state.lastAcceptedAtMs < DESKTOP_DEBOUNCE_MS) {
    return { ok: false, reason: 'debounce' }
  }

  let working = state
  let startedNewRun = false

  if (state.phase === 'finished') {
    working = {
      ...createIdleLive(),
      phase: 'armed',
      lastAcceptedAtMs: 0
    }
    startedNewRun = true
  }

  if (working.triggerCount >= 1 && working.phase !== 'armed') {
    if (working.lastAcceptedAtMs > 0 && nowMs - working.lastAcceptedAtMs < MIN_LAP_MS) {
      return { ok: false, reason: 'min_lap' }
    }
  }

  const next: SkidpadLiveState = {
    ...working,
    times: { ...working.times },
    lastEdgeUs: edgeUs,
    lastAcceptedAtMs: nowMs
  }

  const t = next.triggerCount + 1
  next.triggerCount = t

  if (t === 1) {
    next.phase = 'lap1'
    next.lapStartEdgeUs = edgeUs
    next.lapStartedAtMs = nowMs
    return { ok: true, state: next, finished: false, startedNewRun }
  }

  if (working.lapStartEdgeUs == null) {
    return { ok: false, reason: 'wrong_phase' }
  }

  const lapMs = deltaMs(working.lapStartEdgeUs, edgeUs)

  if (t === 2) {
    next.times.right1Ms = lapMs
    next.phase = 'lap2'
    next.lapStartEdgeUs = edgeUs
    next.lapStartedAtMs = nowMs
    return { ok: true, state: next, finished: false, startedNewRun }
  }

  if (t === 3) {
    next.times.right2Ms = lapMs
    next.times.avgRightMs = avgMs(next.times.right1Ms!, lapMs)
    next.phase = 'lap3'
    next.lapStartEdgeUs = edgeUs
    next.lapStartedAtMs = nowMs
    return { ok: true, state: next, finished: false, startedNewRun }
  }

  if (t === 4) {
    next.times.left1Ms = lapMs
    next.phase = 'lap4'
    next.lapStartEdgeUs = edgeUs
    next.lapStartedAtMs = nowMs
    return { ok: true, state: next, finished: false, startedNewRun }
  }

  if (t === 5) {
    next.times.left2Ms = lapMs
    next.times.avgLeftMs = avgMs(next.times.left1Ms!, lapMs)
    next.phase = 'finished'
    next.lapStartEdgeUs = null
    next.lapStartedAtMs = null
    return { ok: true, state: next, finished: true, startedNewRun }
  }

  return { ok: false, reason: 'wrong_phase' }
}

export function phaseLabel(phase: SkidpadPhase): string {
  switch (phase) {
    case 'idle':
      return 'Idle'
    case 'linking':
      return 'Link check…'
    case 'armed':
      return 'Armed — waiting for start'
    case 'lap1':
      return 'Lap 1 (Right)'
    case 'lap2':
      return 'Lap 2 (Right)'
    case 'lap3':
      return 'Lap 3 (Left)'
    case 'lap4':
      return 'Lap 4 (Left)'
    case 'finished':
      return 'Finished'
    default:
      return phase
  }
}

export function liveRunningMs(state: SkidpadLiveState, nowMs: number): number | null {
  if (state.lapStartedAtMs == null) {
    return null
  }
  if (
    state.phase !== 'lap1' &&
    state.phase !== 'lap2' &&
    state.phase !== 'lap3' &&
    state.phase !== 'lap4'
  ) {
    return null
  }
  return Math.max(0, nowMs - state.lapStartedAtMs)
}
