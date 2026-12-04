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

/** Desktop validation: a second edge this soon is the same break of the beam. */
export const DESKTOP_DEBOUNCE_MS = 100
/** Time-history table keeps this many runs. The raw list is the log ring, not this cap. */
export const SKIDPAD_HISTORY_LIMIT = 24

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

/** Listening for the next gate edge. The first accepted edge is tag `start`. */
export function createListeningLive(): SkidpadLiveState {
  return { ...createIdleLive(), phase: 'armed' }
}

export type SkidpadGateTag = 'start' | 'R1' | 'R2' | 'L1' | 'L2'

export type SkidpadTagMark = {
  runId: number
  tag: SkidpadGateTag
}

export type SkidpadSession = {
  live: SkidpadLiveState
  history: SkidpadRunRow[]
  nextRunId: number
  tags: Record<string, SkidpadTagMark>
}

export function createSkidpadSession(): SkidpadSession {
  return {
    live: createListeningLive(),
    history: [],
    nextRunId: 1,
    tags: {}
  }
}

/** Blank the stopwatch. History rows and tag marks stay. The next edge is tag `start`. */
export function resetSkidpadLive(session: SkidpadSession): SkidpadSession {
  return { ...session, live: createListeningLive() }
}

export function tagForTrigger(trigger: number): SkidpadGateTag | null {
  if (trigger === 1) return 'start'
  if (trigger === 2) return 'R1'
  if (trigger === 3) return 'R2'
  if (trigger === 4) return 'L1'
  if (trigger === 5) return 'L2'
  return null
}

export type GateWallParts = {
  date: string
  hm: string
  ssMmm: string
  full: string
}

/** Split a `ts_us` wall stamp. Milliseconds are the first three digits of the microseconds. */
export function formatGateWall(tsUs: string): GateWallParts | null {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})\d{3}$/.exec(tsUs.trim())
  if (!m) {
    return null
  }
  return {
    date: m[1],
    hm: `${m[2]}:${m[3]}`,
    ssMmm: `${m[4]}.${m[5]}`,
    full: tsUs.trim()
  }
}

export function gateEdgeTagKey(
  tsUs: string,
  devEui?: string,
  devAddr?: number,
  deviceCode?: string
): string {
  return `${tsUs}|${(devEui ?? '').toUpperCase()}|${devAddr ?? ''}|${deviceCode ?? ''}`
}

export function gateEdgeMatchesSlave(
  evt: { dev_eui?: unknown; dev_addr?: unknown },
  slave: { devEui?: string | null; uid64?: string | null; devAddr?: number | null } | null | undefined
): boolean {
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
  | { ok: false; reason: 'debounce' | 'wrong_phase' }
  | { ok: true; state: SkidpadLiveState; finished: boolean; startedNewRun: boolean }

/**
 * Apply one gate edge from the assigned slave.
 * Idle and linking listen the same way as armed: the edge is trigger 1.
 * When phase is `finished`, the edge opens trigger 1 of the next run.
 */
export function acceptGateEdge(
  state: SkidpadLiveState,
  edgeUs: bigint,
  nowMs: number
): GateAcceptResult {
  if (state.lastAcceptedAtMs > 0 && nowMs - state.lastAcceptedAtMs < DESKTOP_DEBOUNCE_MS) {
    return { ok: false, reason: 'debounce' }
  }

  let working = state
  let startedNewRun = false

  if (state.phase === 'idle' || state.phase === 'linking') {
    working = { ...state, phase: 'armed' }
  }

  if (state.phase === 'finished') {
    working = {
      ...createListeningLive(),
      lastAcceptedAtMs: 0
    }
    startedNewRun = true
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
      return 'Ready'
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

export function applySkidpadGate(
  session: SkidpadSession,
  edgeUs: bigint,
  nowMs: number,
  tagKey: string
): SkidpadSession {
  const result = acceptGateEdge(session.live, edgeUs, nowMs)
  if (!result.ok) {
    return session
  }

  const tag = tagForTrigger(result.state.triggerCount)
  let nextRunId = session.nextRunId
  let history = session.history
  let runId = history[0]?.id ?? nextRunId

  if (result.startedNewRun || result.state.triggerCount === 1) {
    runId = nextRunId
    nextRunId += 1
    history = [
      {
        id: runId,
        animKey: nowMs,
        ...EMPTY_TIMES,
        ...result.state.times
      },
      ...history
    ].slice(0, SKIDPAD_HISTORY_LIMIT)
  } else if (history.length > 0) {
    history = [{ ...history[0], ...result.state.times, animKey: nowMs }, ...history.slice(1)]
  } else {
    runId = nextRunId
    nextRunId += 1
    history = [
      {
        id: runId,
        animKey: nowMs,
        ...result.state.times
      }
    ]
  }

  const tags = tag ? { ...session.tags, [tagKey]: { runId, tag } } : session.tags
  return { live: result.state, history, nextRunId, tags }
}

/** Drop tag marks whose gate edge is no longer in the log ring. */
export function pruneSkidpadTags(
  session: SkidpadSession,
  retainKeys: ReadonlySet<string>
): SkidpadSession {
  const tags: Record<string, SkidpadTagMark> = {}
  for (const [key, mark] of Object.entries(session.tags)) {
    if (retainKeys.has(key)) {
      tags[key] = mark
    }
  }
  if (Object.keys(tags).length === Object.keys(session.tags).length) {
    return session
  }
  return { ...session, tags }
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
