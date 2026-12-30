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

/** Default in-app gap. The next tag needs a photoeye hit gap greater than this. */
export const DEFAULT_SKIDPAD_DEBOUNCE_MS = 500

/** Whole milliseconds, or the default when the saved value is missing or not a whole number. */
export function normalizeSkidpadDebounceMs(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : DEFAULT_SKIDPAD_DEBOUNCE_MS
}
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

const TAG_ORDER: SkidpadGateTag[] = ['start', 'R1', 'R2', 'L1', 'L2']

function edgeUsFromTagKey(key: string): bigint | null {
  const ts = key.split('|')[0]
  return ts ? parseTsUsToEpochUs(ts) : null
}

function emptyRunId(tags: Record<string, SkidpadTagMark>, history: SkidpadRunRow[]): number | null {
  for (const row of history) {
    if (!Object.values(tags).some((mark) => mark.runId === row.id)) {
      return row.id
    }
  }
  return null
}

function lowestFreeRunId(tags: Record<string, SkidpadTagMark>, history: SkidpadRunRow[]): number {
  const used = new Set<number>()
  for (const row of history) {
    used.add(row.id)
  }
  for (const mark of Object.values(tags)) {
    used.add(mark.runId)
  }
  let id = 1
  while (used.has(id)) {
    id += 1
  }
  return id
}

const LIVE_PHASE_BY_COUNT = ['lap1', 'lap2', 'lap3', 'lap4'] as const

/** Open-run phase follows the tags still on that run, in order from `start`. */
function phaseFromRunTags(
  tags: Record<string, SkidpadTagMark>,
  runId: number
): Pick<SkidpadLiveState, 'phase' | 'triggerCount' | 'times' | 'lapStartedAtMs' | 'lapStartEdgeUs' | 'lastEdgeUs'> | null {
  const at = new Map<SkidpadGateTag, bigint>()
  for (const [key, mark] of Object.entries(tags)) {
    if (mark.runId !== runId) {
      continue
    }
    const us = edgeUsFromTagKey(key)
    if (us != null) {
      at.set(mark.tag, us)
    }
  }
  let count = 0
  for (const tag of TAG_ORDER) {
    if (!at.has(tag)) {
      break
    }
    count += 1
  }
  if (count === 0) {
    return null
  }
  const times = timesFromRunTags(tags, runId)
  const lastUs = at.get(TAG_ORDER[count - 1]) ?? null
  if (count >= TAG_ORDER.length) {
    return {
      phase: 'finished',
      triggerCount: TAG_ORDER.length,
      times,
      lapStartedAtMs: null,
      lapStartEdgeUs: null,
      lastEdgeUs: lastUs
    }
  }
  const ageMs = lastUs == null ? 0 : Number((BigInt(Date.now()) * 1000n - lastUs) / 1000n)
  return {
    phase: LIVE_PHASE_BY_COUNT[count - 1],
    triggerCount: count,
    times,
    lapStartEdgeUs: lastUs,
    lapStartedAtMs: Date.now() - Math.max(0, ageMs),
    lastEdgeUs: lastUs
  }
}

function timesFromRunTags(tags: Record<string, SkidpadTagMark>, runId: number): SkidpadTimes {
  const at = new Map<SkidpadGateTag, bigint>()
  for (const [key, mark] of Object.entries(tags)) {
    if (mark.runId !== runId) {
      continue
    }
    const us = edgeUsFromTagKey(key)
    if (us == null) {
      continue
    }
    at.set(mark.tag, us)
  }
  const start = at.get('start')
  const r1 = at.get('R1')
  const r2 = at.get('R2')
  const l1 = at.get('L1')
  const l2 = at.get('L2')
  const right1Ms = start != null && r1 != null ? deltaMs(start, r1) : null
  const right2Ms = r1 != null && r2 != null ? deltaMs(r1, r2) : null
  const left1Ms = r2 != null && l1 != null ? deltaMs(r2, l1) : null
  const left2Ms = l1 != null && l2 != null ? deltaMs(l1, l2) : null
  return {
    right1Ms,
    right2Ms,
    avgRightMs: right1Ms != null && right2Ms != null ? avgMs(right1Ms, right2Ms) : null,
    left1Ms,
    left2Ms,
    avgLeftMs: left1Ms != null && left2Ms != null ? avgMs(left1Ms, left2Ms) : null
  }
}

/** Latest other edge with this tag. The edge's own run wins when it already has the tag. */
function otherTagHolder(
  tags: Record<string, SkidpadTagMark>,
  edgeKey: string,
  tag: SkidpadGateTag,
  preferredRunId: number | null
): { key: string; runId: number } | null {
  let best: { key: string; runId: number; us: bigint } | null = null
  for (const [key, mark] of Object.entries(tags)) {
    if (key === edgeKey || mark.tag !== tag) {
      continue
    }
    if (preferredRunId != null && mark.runId !== preferredRunId) {
      continue
    }
    const us = edgeUsFromTagKey(key) ?? -1n
    if (!best || us >= best.us) {
      best = { key, runId: mark.runId, us }
    }
  }
  if (best) {
    return { key: best.key, runId: best.runId }
  }
  if (preferredRunId != null) {
    return otherTagHolder(tags, edgeKey, tag, null)
  }
  return null
}

/**
 * Set or clear one edge's tag and rebuild the affected runs from the photoeye stamps.
 * The raw row stays. The other chip with that tag is cleared. The split uses the new stamp.
 */
export function reassignSkidpadTag(
  session: SkidpadSession,
  edgeKey: string,
  nextTag: SkidpadGateTag | null,
  spanRunId: number | null
): SkidpadSession {
  const existing = session.tags[edgeKey]
  if (nextTag == null && !existing) {
    return session
  }
  if (nextTag != null && !TAG_ORDER.includes(nextTag)) {
    return session
  }

  const tags = { ...session.tags }
  let nextRunId = session.nextRunId
  let runId = existing?.runId ?? spanRunId
  let createdRun = false

  let promotedStart: { runId: number; us: bigint } | null = null

  if (nextTag == null) {
    if (!existing || runId == null) {
      return session
    }
    delete tags[edgeKey]
  } else {
    const holder = otherTagHolder(tags, edgeKey, nextTag, runId)
    const holderUs = holder ? edgeUsFromTagKey(holder.key) : null
    const edgeUs = edgeUsFromTagKey(edgeKey)
    const holderIsLater = holder != null && holderUs != null && edgeUs != null && holderUs > edgeUs
    if (holder) {
      delete tags[holder.key]
      runId = holder.runId
    }
    if (runId == null) {
      runId = nextRunId
      nextRunId += 1
      createdRun = true
    }
    tags[edgeKey] = { runId, tag: nextTag }
    if (holder && holderIsLater && nextTag === 'L2' && holderUs != null) {
      const startRunId = emptyRunId(tags, session.history) ?? lowestFreeRunId(tags, session.history)
      tags[holder.key] = { runId: startRunId, tag: 'start' }
      if (startRunId >= nextRunId) {
        nextRunId = startRunId + 1
      }
      promotedStart = { runId: startRunId, us: holderUs }
    }
  }

  const affected = new Set<number>()
  if (runId != null) {
    affected.add(runId)
  }
  if (existing && existing.runId !== runId) {
    affected.add(existing.runId)
  }

  let history = session.history
  if (promotedStart) {
    const kept = history.find((row) => row.id === promotedStart.runId)
    const row = kept ? { ...kept, ...EMPTY_TIMES } : { id: promotedStart.runId, animKey: 0, ...EMPTY_TIMES }
    history = [row, ...history.filter((item) => item.id !== promotedStart.runId)].slice(0, SKIDPAD_HISTORY_LIMIT)
  }
  if (createdRun && runId != null) {
    const row: SkidpadRunRow = { id: runId, animKey: 0, ...timesFromRunTags(tags, runId) }
    history =
      history.length >= SKIDPAD_HISTORY_LIMIT
        ? [...history.slice(0, SKIDPAD_HISTORY_LIMIT - 1), row]
        : [...history, row]
    affected.delete(runId)
  }

  for (const id of affected) {
    const times = timesFromRunTags(tags, id)
    history = history.map((row) => (row.id === id ? { ...row, ...times } : row))
  }

  const originalOpenId = session.history[0]?.id
  let live = session.live
  if (originalOpenId != null && history.some((row) => row.id === originalOpenId) && affected.has(originalOpenId)) {
    live = { ...live, times: timesFromRunTags(tags, originalOpenId) }
  } else if (originalOpenId != null && !history.some((row) => row.id === originalOpenId) && history[0]) {
    live = { ...live, times: timesFromRunTags(tags, history[0].id) }
  }

  const head = history[0]
  const headHasL2 =
    head != null && Object.values(tags).some((mark) => mark.runId === head.id && mark.tag === 'L2')
  const openHasStart =
    originalOpenId != null &&
    Object.values(tags).some((mark) => mark.runId === originalOpenId && mark.tag === 'start')
  const lapRunning =
    live.phase === 'lap1' || live.phase === 'lap2' || live.phase === 'lap3' || live.phase === 'lap4'
  const finishedRunId =
    runId != null && Object.values(tags).some((mark) => mark.runId === runId && mark.tag === 'L2') ? runId : null
  const openSync =
    originalOpenId != null && affected.has(originalOpenId) ? phaseFromRunTags(tags, originalOpenId) : null
  if (promotedStart) {
    const ageMs = Number((BigInt(Date.now()) * 1000n - promotedStart.us) / 1000n)
    live = {
      ...live,
      phase: 'lap1',
      triggerCount: 1,
      times: { ...EMPTY_TIMES },
      lapStartEdgeUs: promotedStart.us,
      lapStartedAtMs: Date.now() - Math.max(0, ageMs),
      lastEdgeUs: promotedStart.us
    }
  } else if (openSync) {
    live = { ...live, ...openSync }
  } else if (!openHasStart && lapRunning && finishedRunId != null) {
    live = {
      ...live,
      times: timesFromRunTags(tags, finishedRunId),
      phase: 'finished',
      triggerCount: 5,
      lapStartedAtMs: null,
      lapStartEdgeUs: null
    }
  } else if (headHasL2 && lapRunning) {
    live = {
      ...live,
      times: timesFromRunTags(tags, head.id),
      phase: 'finished',
      triggerCount: 5,
      lapStartedAtMs: null,
      lapStartEdgeUs: null
    }
  }

  return { ...session, nextRunId, tags, history, live }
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
  // The master can give an offline slave's address to another slave, so the address never overrides the EUI.
  if (eui && slaveEui) {
    return eui === slaveEui
  }
  if (addr != null && slave.devAddr != null && addr === slave.devAddr) {
    return true
  }
  return false
}

export type F1TimeTone = 'purple' | 'green' | 'yellow'

const F1_TIME_KEYS = ['right1Ms', 'right2Ms', 'left1Ms', 'left2Ms', 'avgRightMs', 'avgLeftMs'] as const

export type F1TimeKey = (typeof F1_TIME_KEYS)[number]

export type F1RowTones = Record<F1TimeKey, F1TimeTone | null>

function blankF1RowTones(): F1RowTones {
  return {
    right1Ms: null,
    right2Ms: null,
    left1Ms: null,
    left2Ms: null,
    avgRightMs: null,
    avgLeftMs: null
  }
}

/**
 * F1 session colors for Time History. History is newest-first.
 * Purple is the fastest in that column (ties share it). Green set a best that a later run beat.
 * Yellow did not improve the best so far. An empty split stays null.
 */
export function f1TimeTones(history: SkidpadRunRow[]): Map<number, F1RowTones> {
  const tones = new Map<number, F1RowTones>()
  for (const row of history) {
    tones.set(row.id, blankF1RowTones())
  }
  for (const key of F1_TIME_KEYS) {
    let best = Infinity
    const ranked: { id: number; ms: number; improved: boolean }[] = []
    for (let i = history.length - 1; i >= 0; i--) {
      const row = history[i]
      const ms = row[key]
      if (ms == null || !Number.isFinite(ms)) {
        continue
      }
      const improved = ms < best
      if (improved) {
        best = ms
      }
      ranked.push({ id: row.id, ms, improved })
    }
    for (const item of ranked) {
      const rowTones = tones.get(item.id)
      if (!rowTones) {
        continue
      }
      rowTones[key] = item.ms === best ? 'purple' : item.improved ? 'green' : 'yellow'
    }
  }
  return tones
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
  nowMs: number,
  debounceMs: number = DEFAULT_SKIDPAD_DEBOUNCE_MS
): GateAcceptResult {
  if (state.lastEdgeUs != null) {
    const gapMs = Number((edgeUs - state.lastEdgeUs) / 1000n)
    if (gapMs <= debounceMs) {
      return { ok: false, reason: 'debounce' }
    }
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
  tagKey: string,
  debounceMs: number = DEFAULT_SKIDPAD_DEBOUNCE_MS
): SkidpadSession {
  const result = acceptGateEdge(session.live, edgeUs, nowMs, debounceMs)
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
