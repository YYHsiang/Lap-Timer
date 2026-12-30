/** Timer tags saved beside a log file, and the lap columns worked out from them. */

import { tagLabel, type AutoxTagMark } from './autoxRun'
import { parseTsUsToEpochUs, type SkidpadTagMark } from './skidpadRun'

export type TimerMode = 'skidpad' | 'autox'

export type TimerTag = {
  mode: TimerMode
  lap: number
  /** `start`, `R1`, `R2`, `L1`, `L2`, or `S/F` and node numbers. */
  tag: string
  /** AutoX only. 0 is start/finish. */
  gate?: number
  /** AutoX only. Number of sections in the course when the edge was tagged. */
  sections?: number
  /** AutoX only. This start/finish hit did not finish the lap before it. */
  opensOnly?: true
}

/** Key is `gateEdgeTagKey`. */
export type TimerTagMap = Record<string, TimerTag>

export function skidpadTimerTag(mark: SkidpadTagMark): TimerTag {
  return { mode: 'skidpad', lap: mark.runId, tag: mark.tag }
}

export function autoxTimerTag(mark: AutoxTagMark, nodeCount: number): TimerTag {
  return {
    mode: 'autox',
    lap: mark.runId,
    tag: tagLabel(mark.gateIndex),
    gate: mark.gateIndex,
    sections: nodeCount + 1,
    ...(mark.opensOnly ? { opensOnly: true as const } : {})
  }
}

/** Copy only what changed between two session tag maps, so older laps keep what was recorded. */
export function applyTagChanges<M>(
  saved: TimerTagMap,
  before: Record<string, M>,
  after: Record<string, M>,
  convert: (mark: M) => TimerTag
): TimerTagMap {
  const next = { ...saved }
  for (const key of Object.keys(before)) {
    if (!(key in after)) {
      delete next[key]
    }
  }
  for (const [key, mark] of Object.entries(after)) {
    if (before[key] !== mark) {
      next[key] = convert(mark)
    }
  }
  return next
}

export type TimerColumns = {
  timer_mode: string
  lap: number
  tag: string
  split: string
  split_s: string
  closed_lap: number | ''
  lap_total_s: string
  side_avg_s: string
}

function edgeUs(key: string): bigint | null {
  const ts = key.split('|')[0]
  return ts ? parseTsUsToEpochUs(ts) : null
}

function gapMs(from: bigint | undefined, to: bigint | undefined): number | null {
  return from != null && to != null && to > from ? Number(to - from) / 1000 : null
}

function seconds(ms: number | null): string {
  return ms == null ? '' : (Math.round(ms) / 1000).toFixed(3)
}

const SKIDPAD_SPLITS: Record<string, { from: string; sideFirst?: string }> = {
  R1: { from: 'start' },
  R2: { from: 'R1', sideFirst: 'start' },
  L1: { from: 'R2' },
  L2: { from: 'L1', sideFirst: 'R2' }
}

/** Lap columns per tagged edge. A split whose other end is missing stays blank. */
export function timerColumns(tags: TimerTagMap): Map<string, TimerColumns> {
  const skidpad = new Map<number, Map<string, bigint>>()
  const autox = new Map<number, { gates: Map<number, bigint>; sections: number }>()
  for (const [key, tag] of Object.entries(tags)) {
    const us = edgeUs(key)
    if (us == null) {
      continue
    }
    if (tag.mode === 'skidpad') {
      const run = skidpad.get(tag.lap) ?? new Map<string, bigint>()
      run.set(tag.tag, us)
      skidpad.set(tag.lap, run)
    } else {
      const lap = autox.get(tag.lap) ?? { gates: new Map<number, bigint>(), sections: 1 }
      lap.gates.set(tag.gate ?? 0, us)
      lap.sections = Math.max(lap.sections, tag.sections ?? 1)
      autox.set(tag.lap, lap)
    }
  }
  const autoxLaps = [...autox.keys()].sort((a, b) => a - b)
  const previousLap = new Map<number, number>()
  autoxLaps.forEach((lap, index) => {
    if (index > 0) {
      previousLap.set(lap, autoxLaps[index - 1])
    }
  })

  const columns = new Map<string, TimerColumns>()
  for (const [key, tag] of Object.entries(tags)) {
    const row: TimerColumns = {
      timer_mode: tag.mode,
      lap: tag.lap,
      tag: tag.tag,
      split: '',
      split_s: '',
      closed_lap: '',
      lap_total_s: '',
      side_avg_s: ''
    }
    columns.set(key, row)
    const us = edgeUs(key) ?? undefined
    if (tag.mode === 'skidpad') {
      const rule = SKIDPAD_SPLITS[tag.tag]
      const run = skidpad.get(tag.lap)
      if (!rule || !run) {
        continue
      }
      // Skidpad keeps whole milliseconds, the same cut the Time History uses.
      const split = gapMs(run.get(rule.from), us)
      if (split == null) {
        continue
      }
      row.split = tag.tag
      row.split_s = seconds(Math.floor(split))
      const first = rule.sideFirst ? gapMs(run.get(rule.sideFirst), run.get(rule.from)) : null
      if (first != null) {
        row.side_avg_s = seconds(Math.round((Math.floor(first) + Math.floor(split)) / 2))
      }
      continue
    }
    const gate = tag.gate ?? 0
    if (gate > 0) {
      const split = gapMs(autox.get(tag.lap)?.gates.get(gate - 1), us)
      if (split != null) {
        row.split = `S${gate}`
        row.split_s = seconds(split)
      }
      continue
    }
    const closed = tag.opensOnly ? undefined : previousLap.get(tag.lap)
    const lap = closed == null ? undefined : autox.get(closed)
    if (closed == null || !lap) {
      continue
    }
    const split = gapMs(lap.gates.get(lap.sections - 1), us)
    if (split != null) {
      row.split = `S${lap.sections}`
      row.split_s = seconds(split)
    }
    const total = gapMs(lap.gates.get(0), us)
    if (split != null || total != null) {
      row.closed_lap = closed
      row.lap_total_s = seconds(total)
    }
  }
  return columns
}
