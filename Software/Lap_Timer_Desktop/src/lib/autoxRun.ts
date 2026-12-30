/** AutoX lap loop: start/finish plus one gate per node. */

import {
  formatSsUuu,
  parseTsUsToEpochUs,
  type F1TimeTone
} from './skidpadRun'

export const AUTOX_HISTORY_LIMIT = 24
export const MAX_AUTOX_NODES = 7
export const DEFAULT_AUTOX_DEBOUNCE_MS = 500

export type AutoxGateAssign = {
  deviceCode: string | null
  devEui: string | null
}

export type AutoxSettings = {
  nodeCount: number
  /** Index 0 is start/finish. Later indexes are nodes in clockwise order. */
  gates: AutoxGateAssign[]
  debounceMs: number
}

export type AutoxTagMark = {
  runId: number
  /** 0 is start/finish. 1..nodeCount are nodes. */
  gateIndex: number
  /** Start/finish hit that opened a lap with none running, so it is not the end of the lap before. */
  opensOnly?: boolean
}

export type AutoxRunRow = {
  id: number
  animKey: number
  sections: Array<number | null>
  totalMs: number | null
}

export type AutoxLive = {
  phase: 'idle' | 'armed' | 'running'
  expectedGate: number
  openRunId: number | null
  sections: Array<number | null>
  sectionStartEdgeUs: bigint | null
  sectionStartedAtMs: number | null
  lastEdgeUsByGate: Array<bigint | null>
}

export type AutoxSession = {
  started: boolean
  nodeCount: number
  live: AutoxLive
  history: AutoxRunRow[]
  nextRunId: number
  tags: Record<string, AutoxTagMark>
}

export function emptyGate(): AutoxGateAssign {
  return { deviceCode: null, devEui: null }
}

export function normalizeAutoxDebounceMs(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : DEFAULT_AUTOX_DEBOUNCE_MS
}

export function normalizeNodeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    return 0
  }
  return Math.min(MAX_AUTOX_NODES, value)
}

export function gatesForCount(nodeCount: number, previous: AutoxGateAssign[] = []): AutoxGateAssign[] {
  const count = normalizeNodeCount(nodeCount)
  const gates: AutoxGateAssign[] = []
  for (let i = 0; i <= count; i++) {
    const prev = previous[i]
    gates.push({
      deviceCode: prev?.deviceCode ?? null,
      devEui: prev?.devEui ?? null
    })
  }
  return gates
}

export function normalizeAutoxSettings(raw: Partial<AutoxSettings> | null | undefined): AutoxSettings {
  const nodeCount = normalizeNodeCount(raw?.nodeCount)
  const gatesIn = Array.isArray(raw?.gates) ? raw.gates : []
  return {
    nodeCount,
    gates: gatesForCount(
      nodeCount,
      gatesIn.map((gate) => ({
        deviceCode: typeof gate?.deviceCode === 'string' ? gate.deviceCode : null,
        devEui: typeof gate?.devEui === 'string' ? gate.devEui : null
      }))
    ),
    debounceMs: normalizeAutoxDebounceMs(raw?.debounceMs)
  }
}

export function tagLabel(gateIndex: number): string {
  return gateIndex === 0 ? 'S/F' : String(gateIndex)
}

export function sectionCount(nodeCount: number): number {
  return normalizeNodeCount(nodeCount) + 1
}

/** True when start/finish and every node already have their own saved slave. */
export function autoxGatesAssigned(settings: AutoxSettings): boolean {
  const codes = settings.gates.map((gate) => gate.deviceCode)
  return (
    codes.length === settings.nodeCount + 1 &&
    codes.every((code) => code != null) &&
    new Set(codes).size === codes.length
  )
}

/** Gate index 0 is start/finish. Later gates sit at equal arc length around the lap. */
export function autoxGateFraction(gateIndex: number, nodeCount: number): number {
  const gates = sectionCount(nodeCount)
  if (gates <= 1) {
    return 0
  }
  return gateIndex / gates
}

export function canAddAutoxNode(nodeCount: number): boolean {
  return normalizeNodeCount(nodeCount) < MAX_AUTOX_NODES
}

/** Hovered lap fraction in [0, 1). The new node splits that segment; pins then sit at equal spacing. */
export function previewAutoxInsert(
  nodeCount: number,
  fraction: number
): { insertAt: number; previewNodeCount: number } {
  const count = normalizeNodeCount(nodeCount)
  const gateCount = count + 1
  const wrapped = ((fraction % 1) + 1) % 1
  let segment = gateCount - 1
  for (let i = 0; i < gateCount; i++) {
    const start = i / gateCount
    const end = (i + 1) / gateCount
    if (wrapped >= start && wrapped < end) {
      segment = i
      break
    }
  }
  return { insertAt: segment + 1, previewNodeCount: count + 1 }
}

function emptySections(nodeCount: number): Array<number | null> {
  return Array.from({ length: sectionCount(nodeCount) }, () => null)
}

export function createIdleLive(nodeCount: number): AutoxLive {
  const count = normalizeNodeCount(nodeCount)
  return {
    phase: 'idle',
    expectedGate: 0,
    openRunId: null,
    sections: emptySections(count),
    sectionStartEdgeUs: null,
    sectionStartedAtMs: null,
    lastEdgeUsByGate: Array.from({ length: count + 1 }, () => null)
  }
}

export function createAutoxSession(nodeCount = 0): AutoxSession {
  const count = normalizeNodeCount(nodeCount)
  return {
    started: false,
    nodeCount: count,
    live: createIdleLive(count),
    history: [],
    nextRunId: 1,
    tags: {}
  }
}

export function startAutoxSession(session: AutoxSession): AutoxSession {
  return {
    ...session,
    started: true,
    live: { ...createIdleLive(session.nodeCount), phase: 'armed' }
  }
}

export function resetAutoxLive(session: AutoxSession): AutoxSession {
  return {
    ...session,
    live: session.started
      ? { ...createIdleLive(session.nodeCount), phase: 'armed' }
      : createIdleLive(session.nodeCount)
  }
}

/** Course edit stops the open lap. History and raw tags stay. */
export function unlockAutoxCourse(session: AutoxSession): AutoxSession {
  return {
    ...session,
    started: false,
    live: createIdleLive(session.nodeCount)
  }
}

export function insertAutoxNode(session: AutoxSession, insertAt: number): AutoxSession {
  const count = normalizeNodeCount(session.nodeCount + 1)
  if (count === session.nodeCount) {
    return session
  }
  const at = Math.max(1, Math.min(insertAt, count))
  const tags: Record<string, AutoxTagMark> = {}
  for (const [key, mark] of Object.entries(session.tags)) {
    tags[key] = mark.gateIndex >= at ? { ...mark, gateIndex: mark.gateIndex + 1 } : mark
  }
  return {
    ...session,
    nodeCount: count,
    tags,
    live: session.started ? { ...createIdleLive(count), phase: 'armed' } : createIdleLive(count)
  }
}

export function removeAutoxNode(session: AutoxSession, gateIndex: number): AutoxSession {
  if (gateIndex < 1 || gateIndex > session.nodeCount) {
    return session
  }
  const count = session.nodeCount - 1
  const tags: Record<string, AutoxTagMark> = {}
  for (const [key, mark] of Object.entries(session.tags)) {
    if (mark.gateIndex === gateIndex) {
      continue
    }
    tags[key] = mark.gateIndex > gateIndex ? { ...mark, gateIndex: mark.gateIndex - 1 } : mark
  }
  return {
    ...session,
    nodeCount: count,
    tags,
    live: session.started ? { ...createIdleLive(count), phase: 'armed' } : createIdleLive(count)
  }
}

export function setAutoxNodeCount(session: AutoxSession, nodeCount: number): AutoxSession {
  const count = normalizeNodeCount(nodeCount)
  const tags: Record<string, AutoxTagMark> = {}
  for (const [key, mark] of Object.entries(session.tags)) {
    if (mark.gateIndex <= count) {
      tags[key] = mark
    }
  }
  return {
    ...session,
    nodeCount: count,
    tags,
    live: session.started
      ? { ...createIdleLive(count), phase: 'armed' }
      : createIdleLive(count)
  }
}

function deltaMs(fromUs: bigint, toUs: bigint): number | null {
  if (toUs <= fromUs) {
    return null
  }
  return Number(toUs - fromUs) / 1000
}

function edgeUsFromKey(key: string): bigint | null {
  const ts = key.split('|')[0]
  return ts ? parseTsUsToEpochUs(ts) : null
}

function debounceOk(lastUs: bigint | null, edgeUs: bigint, debounceMs: number): boolean {
  if (lastUs == null) {
    return true
  }
  const gapMs = Number(edgeUs - lastUs) / 1000
  return gapMs > debounceMs
}

function pushHistory(session: AutoxSession, row: AutoxRunRow): AutoxRunRow[] {
  // A retag can already list the open lap, so the finished row replaces it.
  return [row, ...session.history.filter((item) => item.id !== row.id)].slice(0, AUTOX_HISTORY_LIMIT)
}

/**
 * Accept a gate hit. Out-of-order hits and debounce rejects leave the session
 * unchanged except that a same-gate bounce still updates that gate's last stamp
 * only when the hit was otherwise eligible. Callers list every edge on Raw data.
 */
export function applyAutoxGate(
  session: AutoxSession,
  gateIndex: number,
  edgeUs: bigint,
  nowMs: number,
  edgeKey: string,
  debounceMs: number
): AutoxSession {
  if (!session.started || session.live.phase === 'idle') {
    return session
  }
  if (gateIndex < 0 || gateIndex > session.nodeCount) {
    return session
  }
  const lastUs = session.live.lastEdgeUsByGate[gateIndex] ?? null
  if (!debounceOk(lastUs, edgeUs, debounceMs)) {
    return session
  }
  if (gateIndex !== session.live.expectedGate) {
    const lastEdgeUsByGate = session.live.lastEdgeUsByGate.slice()
    lastEdgeUsByGate[gateIndex] = edgeUs
    return { ...session, live: { ...session.live, lastEdgeUsByGate } }
  }

  const lastEdgeUsByGate = session.live.lastEdgeUsByGate.slice()
  lastEdgeUsByGate[gateIndex] = edgeUs
  const tags = { ...session.tags }

  if (gateIndex === 0 && session.live.openRunId == null) {
    const runId = session.nextRunId
    tags[edgeKey] = { runId, gateIndex: 0, opensOnly: true }
    return {
      ...session,
      nextRunId: runId + 1,
      tags,
      live: {
        ...session.live,
        phase: 'running',
        expectedGate: session.nodeCount === 0 ? 0 : 1,
        openRunId: runId,
        sections: emptySections(session.nodeCount),
        sectionStartEdgeUs: edgeUs,
        sectionStartedAtMs: nowMs,
        lastEdgeUsByGate
      }
    }
  }

  const openRunId = session.live.openRunId
  const sectionStart = session.live.sectionStartEdgeUs
  if (openRunId == null || sectionStart == null) {
    return session
  }

  const sections = session.live.sections.slice()
  const sectionIndex = gateIndex === 0 ? session.nodeCount : gateIndex - 1
  sections[sectionIndex] = deltaMs(sectionStart, edgeUs)

  if (gateIndex !== 0) {
    tags[edgeKey] = { runId: openRunId, gateIndex }
    return {
      ...session,
      tags,
      live: {
        ...session.live,
        phase: 'running',
        expectedGate: gateIndex === session.nodeCount ? 0 : gateIndex + 1,
        sections,
        sectionStartEdgeUs: edgeUs,
        sectionStartedAtMs: nowMs,
        lastEdgeUsByGate
      }
    }
  }

  const totalMs = sections.every((value) => value != null)
    ? sections.reduce((sum, value) => sum + (value ?? 0), 0)
    : null
  const row: AutoxRunRow = {
    id: openRunId,
    animKey: nowMs,
    sections,
    totalMs
  }
  const nextRunId = session.nextRunId
  tags[edgeKey] = { runId: nextRunId, gateIndex: 0 }
  return {
    ...session,
    history: pushHistory(session, row),
    nextRunId: nextRunId + 1,
    tags,
    live: {
      ...session.live,
      phase: 'running',
      expectedGate: session.nodeCount === 0 ? 0 : 1,
      openRunId: nextRunId,
      sections: emptySections(session.nodeCount),
      sectionStartEdgeUs: edgeUs,
      sectionStartedAtMs: nowMs,
      lastEdgeUsByGate
    }
  }
}

export function liveSectionMs(live: AutoxLive, nowMs: number): number | null {
  if (live.phase !== 'running' || live.sectionStartedAtMs == null) {
    return null
  }
  return Math.max(0, nowMs - live.sectionStartedAtMs)
}

export function activeSectionIndex(session: AutoxSession): number | null {
  if (session.live.phase !== 'running' || session.live.openRunId == null) {
    return null
  }
  if (session.live.expectedGate === 0) {
    return session.nodeCount
  }
  return session.live.expectedGate - 1
}

export function autoxTimeTones(history: AutoxRunRow[]): Map<number, Array<F1TimeTone | null>> {
  const tones = new Map<number, Array<F1TimeTone | null>>()
  const width = history.reduce((max, row) => Math.max(max, row.sections.length + 1), 0)
  const best = Array.from({ length: width }, () => null as number | null)
  const chronological = [...history].reverse()
  for (const row of chronological) {
    const values = [...row.sections, row.totalMs]
    const rowTones: Array<F1TimeTone | null> = values.map((value, index) => {
      if (value == null) {
        return null
      }
      const currentBest = best[index]
      if (currentBest == null || value < currentBest) {
        best[index] = value
        return 'purple'
      }
      return 'yellow'
    })
    tones.set(row.id, rowTones)
  }
  // A later lap that beat an earlier purple turns that earlier cell green.
  const bestNow = Array.from({ length: width }, () => null as number | null)
  for (const row of chronological) {
    const values = [...row.sections, row.totalMs]
    values.forEach((value, index) => {
      if (value == null) {
        return
      }
      if (bestNow[index] == null || value < (bestNow[index] as number)) {
        bestNow[index] = value
      }
    })
  }
  for (const row of history) {
    const rowTones = tones.get(row.id)
    if (!rowTones) {
      continue
    }
    const values = [...row.sections, row.totalMs]
    tones.set(
      row.id,
      rowTones.map((tone, index) => {
        const value = values[index]
        if (value == null || tone == null) {
          return tone
        }
        if (bestNow[index] != null && value === bestNow[index]) {
          return 'purple'
        }
        return tone === 'purple' ? 'green' : tone
      })
    )
  }
  return tones
}

/** `SS.mmm` below a minute, `M:SS.mmm` from 60 s. */
export function formatAutoxTime(ms: number | null | undefined): string {
  const total = ms == null || !Number.isFinite(ms) ? 0 : Math.round(ms)
  if (total < 60_000) {
    return formatSsUuu(ms)
  }
  return `${Math.floor(total / 60_000)}:${formatSsUuu(total % 60_000)}`
}

export function pruneAutoxTags(session: AutoxSession, retain: Set<string>): AutoxSession {
  const tags: Record<string, AutoxTagMark> = {}
  for (const [key, mark] of Object.entries(session.tags)) {
    if (retain.has(key)) {
      tags[key] = mark
    }
  }
  return { ...session, tags }
}

export function reassignAutoxTag(
  session: AutoxSession,
  edgeKey: string,
  gateIndex: number | null,
  spanRunId: number | null
): AutoxSession {
  if (gateIndex != null && (gateIndex < 0 || gateIndex > session.nodeCount)) {
    return session
  }
  const tags = { ...session.tags }
  const existing = tags[edgeKey]
  if (gateIndex == null) {
    if (!existing) {
      return session
    }
    delete tags[edgeKey]
    return rebuildFromTags({ ...session, tags })
  }
  const runId = existing?.runId ?? spanRunId ?? session.nextRunId
  let opensOnly = existing?.gateIndex === gateIndex && existing.opensOnly
  for (const [key, mark] of Object.entries(tags)) {
    if (key !== edgeKey && mark.runId === runId && mark.gateIndex === gateIndex) {
      opensOnly = opensOnly || mark.opensOnly
      delete tags[key]
    }
  }
  tags[edgeKey] = { runId, gateIndex, ...(opensOnly ? { opensOnly: true } : {}) }
  const nextRunId = Math.max(session.nextRunId, runId + 1)
  return rebuildFromTags({ ...session, tags, nextRunId })
}

function rebuildFromTags(session: AutoxSession): AutoxSession {
  const byRun = new Map<number, Map<number, bigint>>()
  const openedFresh = new Set<number>()
  for (const [key, mark] of Object.entries(session.tags)) {
    const us = edgeUsFromKey(key)
    if (us == null) {
      continue
    }
    if (mark.gateIndex === 0 && mark.opensOnly) {
      openedFresh.add(mark.runId)
    }
    const gates = byRun.get(mark.runId) ?? new Map<number, bigint>()
    gates.set(mark.gateIndex, us)
    byRun.set(mark.runId, gates)
  }
  const runIds = [...byRun.keys()].sort((a, b) => a - b)
  const history: AutoxRunRow[] = []
  for (let i = 0; i < runIds.length; i++) {
    const id = runIds[i]
    const gates = byRun.get(id)
    if (!gates) {
      continue
    }
    const nextId = runIds[i + 1]
    const next = nextId != null && !openedFresh.has(nextId) ? byRun.get(nextId) : undefined
    const sections = emptySections(session.nodeCount)
    for (let gate = 0; gate < session.nodeCount; gate++) {
      const from = gates.get(gate)
      const to = gates.get(gate + 1)
      sections[gate] = from != null && to != null ? deltaMs(from, to) : null
    }
    const lastNode = gates.get(session.nodeCount)
    const end = next?.get(0)
    const start = gates.get(0)
    sections[session.nodeCount] =
      session.nodeCount === 0
        ? start != null && end != null
          ? deltaMs(start, end)
          : null
        : lastNode != null && end != null
          ? deltaMs(lastNode, end)
          : null
    const totalMs =
      start != null && end != null
        ? deltaMs(start, end)
        : sections.every((value) => value != null)
          ? sections.reduce((sum, value) => sum + (value ?? 0), 0)
          : null
    if (gates.size === 0) {
      continue
    }
    history.push({ id, animKey: id, sections, totalMs })
  }
  history.reverse()
  const openId = runIds.length > 0 ? runIds[runIds.length - 1] : null
  const openGates = openId != null ? byRun.get(openId) : undefined
  const openComplete =
    openGates != null &&
    history[0]?.id === openId &&
    history[0].totalMs != null
  let live = session.live
  if (session.started && openGates && openId != null && !openComplete) {
    let expected = 0
    for (let gate = 0; gate <= session.nodeCount; gate++) {
      if (!openGates.has(gate)) {
        expected = gate
        break
      }
      expected = gate === session.nodeCount ? 0 : gate + 1
    }
    const sections = emptySections(session.nodeCount)
    for (let gate = 0; gate < session.nodeCount; gate++) {
      const from = openGates.get(gate)
      const to = openGates.get(gate + 1)
      sections[gate] = from != null && to != null ? deltaMs(from, to) : null
    }
    const lastStamp =
      [...openGates.entries()].sort((a, b) => a[0] - b[0]).at(-1)?.[1] ?? null
    live = {
      ...session.live,
      phase: openGates.has(0) ? 'running' : 'armed',
      expectedGate: expected,
      openRunId: openGates.has(0) ? openId : null,
      sections,
      sectionStartEdgeUs: lastStamp,
      sectionStartedAtMs: lastStamp == null ? null : Date.now()
    }
  }
  return {
    ...session,
    history: history.filter((row) => row.totalMs != null || row.id === openId).slice(0, AUTOX_HISTORY_LIMIT),
    live
  }
}
