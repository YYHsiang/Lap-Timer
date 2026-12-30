import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { gateEdgeKeyOf, rawDeviceLabel } from '@/lib/gateDevice'
import { formatGateWall } from '@/lib/skidpadRun'
import { useAppStore, type Device, type NdjsonEvent } from '@/store/appStore'

export type RawTagChoice<T> = { value: T; label: string; tone: 'start' | 'r' | 'l' }
export type RawTagMark<T> = { runId: number; value: T }

/** Gate edges on screen. Same array until a gate edge is added or dropped, so other events do not redraw the list. */
function useGateEdges(): NdjsonEvent[] {
  const events = useAppStore((s) => s.events)
  const previous = useRef<NdjsonEvent[]>([])
  return useMemo(() => {
    const edges = events.filter((evt) => evt.evt === 'gate_edge')
    const last = previous.current
    if (edges.length === last.length && edges[0] === last[0] && edges.at(-1) === last.at(-1)) {
      return last
    }
    previous.current = edges
    return edges
  }, [events])
}

/** Same array until a slave's identity changes. Device rows change on every event. */
function useSlaveIdentities(): Pick<Device, 'deviceCode' | 'role' | 'devEui' | 'uid64' | 'devAddr'>[] {
  const signature = useAppStore((s) =>
    JSON.stringify(
      s.devices
        .filter((device) => device.role === 'slave')
        .map(({ deviceCode, role, devEui, uid64, devAddr }) => ({ deviceCode, role, devEui, uid64, devAddr }))
    )
  )
  return useMemo(() => JSON.parse(signature), [signature])
}

type Props<T> = {
  marks: Record<string, RawTagMark<T>>
  choices: RawTagChoice<T>[]
  /** Draws a line through each run, and an untagged edge inside a run joins that run when tagged. */
  groupRuns?: boolean
  onReassign: (edgeKey: string, value: T | null, spanRunId: number | null) => void
}

function RawEdgeListInner<T extends string | number>({ marks, choices, groupRuns, onReassign }: Props<T>) {
  const edges = useGateEdges()
  const slaves = useSlaveIdentities()
  const [openKey, setOpenKey] = useState<string | null>(null)

  const rows = useMemo(() => {
    let previousDate: string | null = null
    return [...edges].reverse().map((evt, index) => {
      const tsUs = typeof evt.ts_us === 'string' ? evt.ts_us : ''
      const wall = tsUs ? formatGateWall(tsUs) : null
      const date = wall && wall.date !== previousDate ? wall.date : null
      if (wall) {
        previousDate = wall.date
      }
      const key = gateEdgeKeyOf(evt)
      return {
        id: `${edges.length - index}`,
        key,
        mark: key ? marks[key] : undefined,
        date,
        hm: wall?.hm ?? '',
        ssMmm: wall?.ssMmm ?? tsUs,
        full: wall?.full ?? tsUs,
        device: rawDeviceLabel(evt, slaves)
      }
    })
  }, [edges, marks, slaves])

  const spans = useMemo(() => {
    const found = new Map<number, { runId: number; start: number; end: number }>()
    if (!groupRuns) {
      return []
    }
    rows.forEach((row, index) => {
      if (!row.mark) {
        return
      }
      const span = found.get(row.mark.runId)
      if (span) {
        span.end = index
      } else {
        found.set(row.mark.runId, { runId: row.mark.runId, start: index, end: index })
      }
    })
    return [...found.values()]
  }, [groupRuns, rows])

  useEffect(() => {
    if (openKey == null) {
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.skidpad-tag-anchor[data-open="true"]')) {
        return
      }
      setOpenKey(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [openKey])

  return (
    <div className="skidpad-raw">
      <div className="skidpad-raw-head">
        <span>#</span>
        <span>tag</span>
        <span />
      </div>
      {rows.length === 0 ? (
        <p className="muted skidpad-raw-empty">No gate edges yet</p>
      ) : (
        <ul className="skidpad-raw-list">
          {rows.map((row, index) => {
            const span = spans.find((item) => index >= item.start && index <= item.end)
            const inSpan = span != null && span.start !== span.end
            const runId = groupRuns
              ? span && index === Math.floor((span.start + span.end) / 2)
                ? span.runId
                : null
              : row.mark?.runId ?? null
            const choice = row.mark && choices.find((item) => item.value === row.mark?.value)
            const open = row.key != null && openKey === row.key
            const pick = (value: T | null) => {
              if (row.key) {
                onReassign(row.key, value, row.mark?.runId ?? span?.runId ?? null)
              }
              setOpenKey(null)
            }
            return (
              <li key={row.id} className="skidpad-raw-row">
                <div
                  className={`skidpad-raw-rail${inSpan ? ' in-span' : ''}${
                    inSpan && index === span.start ? ' is-start' : ''
                  }${inSpan && index === span.end ? ' is-end' : ''}`}
                >
                  {runId != null ? (
                    <span className="skidpad-raw-num">{runId}</span>
                  ) : span && (index === span.start || index === span.end) ? (
                    <span className="skidpad-raw-dot" />
                  ) : null}
                </div>
                <div className="skidpad-tag-slot">
                  <div className="skidpad-tag-anchor" data-open={open ? 'true' : undefined}>
                    <button
                      type="button"
                      className={`skidpad-tag ${choice?.tone ?? 'skidpad-tag-empty'}`}
                      aria-expanded={open}
                      aria-label={choice ? `Tag ${choice.label}` : 'Assign tag'}
                      disabled={row.key == null}
                      onClick={() => setOpenKey(open ? null : row.key)}
                    >
                      {choice?.label ?? 'Tag'}
                    </button>
                    {open && (
                      <ul className="skidpad-tag-list">
                        {choices.map((item) => (
                          <li key={item.value}>
                            <button
                              type="button"
                              className={`skidpad-tag ${item.tone}`}
                              onClick={() => pick(item.value)}
                            >
                              {item.label}
                            </button>
                          </li>
                        ))}
                        <li>
                          <button
                            type="button"
                            className="skidpad-tag skidpad-tag-empty"
                            onClick={() => pick(null)}
                          >
                            none
                          </button>
                        </li>
                      </ul>
                    )}
                  </div>
                </div>
                <article className="skidpad-raw-card" title={row.full || undefined}>
                  {row.date && <div className="skidpad-raw-date">{row.date}</div>}
                  <div className="skidpad-raw-time-row">
                    <div className="skidpad-raw-time">
                      {row.hm && <span className="skidpad-raw-hm">{row.hm}</span>}
                      <span className="skidpad-raw-ss">{row.ssMmm || '—'}</span>
                    </div>
                  </div>
                  <div className="skidpad-raw-device">{row.device}</div>
                </article>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** Gate edges newest first, each with a tag menu. Redraws only when edges, tags or photoeyes change. */
export const RawEdgeList = memo(RawEdgeListInner) as typeof RawEdgeListInner
