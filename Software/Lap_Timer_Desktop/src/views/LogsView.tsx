import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { photoeyeCodeOf } from '@/lib/gateDevice'
import {
  EMPTY_LOG_FILTER,
  isLogFilterActive,
  matchesLogFilter,
  senderCodeOf,
  tagsByRow,
  type LogFilter
} from '@/lib/logExport'
import type { TimerMode, TimerTagMap } from '@/lib/timerTags'
import { useAppStore, type NdjsonEvent } from '@/store/appStore'

const ROW_HEIGHT = 36
/** Extra rows drawn above and below the visible part. */
const OVERSCAN = 12
const COLUMN_COUNT = 8
const MODE_LABEL: Record<TimerMode, string> = { skidpad: 'Skidpad', autox: 'AutoX' }

/** Search text per event. Events never change, so each is turned into text once. */
const searchTexts = new WeakMap<NdjsonEvent, string>()

function searchText(evt: NdjsonEvent): string {
  let text = searchTexts.get(evt)
  if (text == null) {
    text = JSON.stringify(evt).toLowerCase()
    searchTexts.set(evt, text)
  }
  return text
}

function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? ''
}

/** `2026-12-27_140322.ndjson` to `2026-12-27 14:03:22`. */
function sessionLabel(name: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})(\d{2})(?:_(\d+))?\.ndjson$/.exec(name)
  return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]}${m[5] ? ` (${m[5]})` : ''}` : name
}

function sizeLabel(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

type LoadedSession = { name: string; events: NdjsonEvent[]; total: number; tags: TimerTagMap }

export function LogsView() {
  const liveEvents = useAppStore((s) => s.events)
  const liveDropped = useAppStore((s) => s.eventsDroppedTotal)
  const liveTags = useAppStore((s) => s.logTags)
  const logTagsError = useAppStore((s) => s.logTagsError)
  const eventLogPath = useAppStore((s) => s.eventLogPath)

  const [sessions, setSessions] = useState<{ name: string; sizeBytes: number }[]>([])
  /** Empty means this session. */
  const [sessionName, setSessionName] = useState('')
  const [loaded, setLoaded] = useState<LoadedSession | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [filter, setFilter] = useState<LogFilter>(EMPTY_LOG_FILTER)
  const activeFilter = useDeferredValue(filter)
  const [exporting, setExporting] = useState(false)
  const [exportNote, setExportNote] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    void window.lapTimer.events.sessions().then(setSessions)
  }, [])

  useEffect(() => {
    setLoaded(null)
    setLoadError(null)
    if (!sessionName) {
      return
    }
    let current = true
    void window.lapTimer.events.readSession(sessionName).then((res) => {
      if (!current) {
        return
      }
      if (res.ok) {
        setLoaded({ name: sessionName, events: res.events ?? [], total: res.total ?? 0, tags: res.tags ?? {} })
      } else {
        setLoadError(res.error ?? 'Could not read the log file')
      }
    })
    return () => {
      current = false
    }
  }, [sessionName])

  const isLive = sessionName === ''
  const loading = !isLive && !loaded && !loadError
  const events = useMemo(() => (isLive ? liveEvents : (loaded?.events ?? [])), [isLive, liveEvents, loaded])
  const tags = isLive ? liveTags : (loaded?.tags ?? {})
  const total = isLive ? liveDropped + liveEvents.length : (loaded?.total ?? 0)
  /** Position in the whole session of the first event on screen. It stays with an event when older ones drop. */
  const firstIndex = total - events.length

  const rowTags = useMemo(() => tagsByRow(events, tags), [events, tags])

  const { evtNames, deviceCodes } = useMemo(() => {
    const names = new Set<string>()
    const codes = new Set<string>()
    for (const evt of events) {
      if (typeof evt.evt === 'string') {
        names.add(evt.evt)
      }
      const sender = senderCodeOf(evt)
      if (sender) {
        codes.add(sender)
      }
      const photoeye = photoeyeCodeOf(evt)
      if (photoeye) {
        codes.add(photoeye)
      }
    }
    return { evtNames: [...names].sort(), deviceCodes: [...codes].sort() }
  }, [events])

  /** Indexes into `events` that pass the filter, oldest first. Null means all of them. */
  const matches = useMemo(() => {
    if (!isLogFilterActive(activeFilter)) {
      return null
    }
    const found: number[] = []
    events.forEach((evt, index) => {
      if (matchesLogFilter(evt, rowTags.get(index), activeFilter, searchText)) {
        found.push(index)
      }
    })
    return found
  }, [events, rowTags, activeFilter])
  const shown = matches ? matches.length : events.length
  /** Row 0 is the newest event. */
  const eventIndexAt = (row: number) => (matches ? matches[shown - 1 - row] : shown - 1 - row)

  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewHeight, setViewHeight] = useState(600)
  const anchorRef = useRef<{ index: number; offset: number } | null>(null)
  const listKey = `${sessionName}|${JSON.stringify(activeFilter)}`
  const listKeyRef = useRef(listKey)

  useEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    const observer = new ResizeObserver(() => setViewHeight(el.clientHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // New events are added on top. Move the scroll position with them so the rows being read stay put.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    if (listKeyRef.current !== listKey) {
      listKeyRef.current = listKey
      anchorRef.current = null
      el.scrollTop = 0
      setScrollTop(0)
      return
    }
    const anchor = anchorRef.current
    if (!anchor) {
      return
    }
    const target = anchor.index - firstIndex
    let row: number
    if (matches) {
      let low = 0
      let high = matches.length
      while (low < high) {
        const mid = (low + high) >> 1
        if (matches[mid] < target) {
          low = mid + 1
        } else {
          high = mid
        }
      }
      row = matches.length - 1 - low
    } else {
      row = events.length - 1 - target
    }
    const top = Math.max(0, row) * ROW_HEIGHT + anchor.offset
    if (Math.abs(top - el.scrollTop) >= 1) {
      el.scrollTop = top
      setScrollTop(el.scrollTop)
    }
  }, [events, matches, firstIndex, listKey])

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    const top = el.scrollTop
    setScrollTop(top)
    const row = Math.floor(top / ROW_HEIGHT)
    anchorRef.current =
      top > 0 && row < shown ? { index: firstIndex + eventIndexAt(row), offset: top - row * ROW_HEIGHT } : null
  }

  const firstRow = Math.max(0, Math.min(shown, Math.floor(scrollTop / ROW_HEIGHT)) - OVERSCAN)
  const lastRow = Math.min(shown, Math.ceil((scrollTop + viewHeight) / ROW_HEIGHT) + OVERSCAN)

  const setField = <K extends keyof LogFilter>(key: K, value: LogFilter[K]) =>
    setFilter((current) => ({ ...current, [key]: value }))

  const exportCsv = async () => {
    setExporting(true)
    setExportNote(null)
    const res = isLive
      ? await window.lapTimer.events.exportCsv(fileName(eventLogPath), filter, liveTags)
      : await window.lapTimer.events.exportCsv(sessionName, filter)
    setExporting(false)
    if (res.ok) {
      setExportNote({ ok: true, text: `Exported ${(res.rows ?? 0).toLocaleString('en')} rows to ${res.path}` })
    } else if (!res.cancelled) {
      setExportNote({ ok: false, text: `Export failed: ${res.error ?? 'unknown error'}` })
    }
  }

  const emptyText = loading
    ? 'Reading the log file…'
    : loadError
      ? `Could not read this log: ${loadError}`
      : events.length > 0
        ? 'No events match the filters.'
        : isLive
          ? 'No events yet. Connect the master from Devices.'
          : 'This log has no events.'

  return (
    <div className="logs-view">
      <div className="logs-bar">
        <select aria-label="Log session" value={sessionName} onChange={(e) => setSessionName(e.target.value)}>
          <option value="">This session</option>
          {sessions.map((item) => (
            <option key={item.name} value={item.name}>
              {sessionLabel(item.name)} · {sizeLabel(item.sizeBytes)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={`logs-toggle${filter.gateOnly ? ' on' : ''}`}
          aria-pressed={filter.gateOnly}
          onClick={() => setField('gateOnly', !filter.gateOnly)}
        >
          Gate edges only
        </button>
        <select aria-label="Event type" value={filter.evt} onChange={(e) => setField('evt', e.target.value)}>
          <option value="">All events</option>
          {evtNames.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <select aria-label="Device" value={filter.device} onChange={(e) => setField('device', e.target.value)}>
          <option value="">All devices</option>
          {deviceCodes.map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </select>
        <select
          aria-label="Timer"
          value={filter.mode}
          onChange={(e) => setField('mode', e.target.value as LogFilter['mode'])}
        >
          <option value="">All timers</option>
          <option value="skidpad">Skidpad</option>
          <option value="autox">AutoX</option>
        </select>
        <input
          type="search"
          aria-label="Search events"
          placeholder="Search"
          value={filter.text}
          onChange={(e) => setField('text', e.target.value)}
        />
        <button
          type="button"
          className="primary logs-export"
          disabled={exporting || loading || loadError != null || total === 0}
          onClick={() => void exportCsv()}
        >
          {exporting ? 'Exporting…' : 'Export CSV'}
        </button>
      </div>

      <div className="logs-count" role="status">
        <span>
          {shown.toLocaleString('en')} / {events.length.toLocaleString('en')} events
          {total > events.length
            ? ` · newest ${events.length.toLocaleString('en')} of ${total.toLocaleString('en')} shown, export includes all`
            : ''}
        </span>
        {isLogFilterActive(filter) && (
          <button type="button" className="ghost" onClick={() => setFilter(EMPTY_LOG_FILTER)}>
            Clear filters
          </button>
        )}
        {exportNote && <span className={exportNote.ok ? 'ok' : 'bad'}>{exportNote.text}</span>}
        {isLive && logTagsError && <span className="bad">Timer tags are not being saved: {logTagsError}</span>}
      </div>

      <div className="logs-scroll" ref={scrollRef} onScroll={onScroll}>
        <table>
          <colgroup>
            <col style={{ width: 200 }} />
            <col style={{ width: 150 }} />
            <col style={{ width: 96 }} />
            <col style={{ width: 80 }} />
            <col style={{ width: 52 }} />
            <col style={{ width: 60 }} />
            <col style={{ width: 60 }} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>Time</th>
              <th>Event</th>
              <th>Device</th>
              <th>Timer</th>
              <th>Lap</th>
              <th>Tag</th>
              <th>RSSI</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {firstRow > 0 && (
              <tr aria-hidden="true">
                <td className="logs-spacer" colSpan={COLUMN_COUNT} style={{ height: firstRow * ROW_HEIGHT }} />
              </tr>
            )}
            {Array.from({ length: Math.max(0, lastRow - firstRow) }, (_, i) => {
              const index = eventIndexAt(firstRow + i)
              const evt = events[index]
              const tag = rowTags.get(index)
              const sender = senderCodeOf(evt)
              const json = JSON.stringify(evt)
              return (
                <tr key={firstIndex + index} style={{ height: ROW_HEIGHT }}>
                  <td className="mono">{String(evt.ts ?? '')}</td>
                  <td title={String(evt.evt ?? '')}>{String(evt.evt ?? '')}</td>
                  <td className="mono" title={sender ? `Sent by ${sender}` : undefined}>
                    {(photoeyeCodeOf(evt) ?? sender) || '—'}
                  </td>
                  <td>{tag ? MODE_LABEL[tag.mode] : ''}</td>
                  <td>{tag ? tag.lap : ''}</td>
                  <td>{tag ? tag.tag : ''}</td>
                  <td>{evt.rssi != null ? String(evt.rssi) : '—'}</td>
                  <td className="mono" title={json}>
                    {json.slice(0, 400)}
                  </td>
                </tr>
              )
            })}
            {lastRow < shown && (
              <tr aria-hidden="true">
                <td className="logs-spacer" colSpan={COLUMN_COUNT} style={{ height: (shown - lastRow) * ROW_HEIGHT }} />
              </tr>
            )}
          </tbody>
        </table>
        {shown === 0 && <p className={loadError ? 'logs-empty bad' : 'logs-empty'}>{emptyText}</p>}
      </div>

      {isLive && (
        <p className="logs-file-path">
          Log file <span>{eventLogPath || '…'}</span>
        </p>
      )}
    </div>
  )
}
