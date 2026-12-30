/** Log filters and CSV rows. Shared by the Logs page and the main process, so both keep the same rows. */

import { gateEdgeKeyOf, photoeyeCodeOf } from './gateDevice'
import { timerColumns, type TimerColumns, type TimerMode, type TimerTag, type TimerTagMap } from './timerTags'

type Evt = Record<string, unknown>

export type LogFilter = {
  /** Empty means every event type. */
  evt: string
  /** Eight-character code. Matches the sender or the photoeye. Empty means every device. */
  device: string
  mode: TimerMode | ''
  text: string
  gateOnly: boolean
}

export const EMPTY_LOG_FILTER: LogFilter = { evt: '', device: '', mode: '', text: '', gateOnly: false }

export function isLogFilterActive(filter: LogFilter): boolean {
  return Boolean(filter.evt || filter.device || filter.mode || filter.text.trim() || filter.gateOnly)
}

function str(evt: Evt, key: string): string {
  const v = evt[key]
  return typeof v === 'string' ? v : ''
}

export function senderCodeOf(evt: Evt): string {
  return str(evt, 'device_code').slice(0, 8).toUpperCase()
}

/** Tags by position in `events`. A repeated uplink has the same key, so only its first line is tagged. */
export function tagsByRow(events: Evt[], tags: TimerTagMap): Map<number, TimerTag> {
  const rows = new Map<number, TimerTag>()
  const used = new Set<string>()
  events.forEach((evt, index) => {
    const key = evt.evt === 'gate_edge' ? gateEdgeKeyOf(evt) : null
    if (key == null || used.has(key)) {
      return
    }
    used.add(key)
    if (tags[key]) {
      rows.set(index, tags[key])
    }
  })
  return rows
}

export function matchesLogFilter(
  evt: Evt,
  tag: TimerTag | undefined,
  filter: LogFilter,
  searchText: (evt: Evt) => string = (e) => JSON.stringify(e).toLowerCase()
): boolean {
  if (filter.gateOnly && evt.evt !== 'gate_edge') {
    return false
  }
  if (filter.evt && evt.evt !== filter.evt) {
    return false
  }
  if (filter.mode && tag?.mode !== filter.mode) {
    return false
  }
  if (filter.device && senderCodeOf(evt) !== filter.device && photoeyeCodeOf(evt) !== filter.device) {
    return false
  }
  const text = filter.text.trim().toLowerCase()
  if (text && !searchText(evt).includes(text)) {
    return false
  }
  return true
}

const TIMER_COLUMNS: (keyof TimerColumns)[] = [
  'timer_mode',
  'lap',
  'tag',
  'split',
  'split_s',
  'closed_lap',
  'lap_total_s',
  'side_avg_s'
]

const CSV_COLUMNS = [
  'ts',
  'evt',
  'device_code',
  'photoeye',
  'dev_eui',
  'ts_us',
  'ts_us_raw',
  'rssi',
  'snr',
  ...TIMER_COLUMNS,
  'raw_json'
]

export const CSV_HEADER = CSV_COLUMNS.join(',')

function cell(value: unknown): string {
  if (value == null) {
    return ''
  }
  const text = String(value).trim()
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * Turns log lines into CSV rows, one call per line in file order.
 * Returns null for a line the filter drops. A line that is not JSON is kept in `raw_json` when nothing is filtered.
 */
export function createCsvRowWriter(tags: TimerTagMap, filter: LogFilter): (line: string) => string | null {
  const columns = timerColumns(tags)
  const used = new Set<string>()
  const filtered = isLogFilterActive(filter)
  return (line) => {
    const raw = line.trim()
    if (!raw) {
      return null
    }
    let evt: Evt | null = null
    try {
      const parsed: unknown = JSON.parse(raw)
      evt = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Evt) : null
    } catch {
      evt = null
    }
    if (!evt) {
      return filtered ? null : [...CSV_COLUMNS.slice(1).map(() => ''), cell(raw)].join(',')
    }
    const key = evt.evt === 'gate_edge' ? gateEdgeKeyOf(evt) : null
    // A repeated uplink has the same key. Only its first line carries the lap, so times are not counted twice.
    const first = key != null && !used.has(key)
    if (key != null) {
      used.add(key)
    }
    const tag = first && key != null ? tags[key] : undefined
    if (!matchesLogFilter(evt, tag, filter)) {
      return null
    }
    const timer = first && key != null ? columns.get(key) : undefined
    return [
      evt.ts,
      evt.evt,
      evt.device_code,
      photoeyeCodeOf(evt),
      evt.dev_eui,
      evt.ts_us,
      evt.ts_us_raw,
      evt.rssi,
      evt.snr,
      ...TIMER_COLUMNS.map((name) => timer?.[name]),
      raw
    ]
      .map(cell)
      .join(',')
  }
}
