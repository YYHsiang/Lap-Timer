import { useMemo, useRef, useState, type MouseEvent } from 'react'
import { autoxGateFraction, canAddAutoxNode, formatAutoxTime } from '@/lib/autoxRun'

const CX = 400
const CY = 240
const HALF = 190
const RADIUS = 160
const STRAIGHT = HALF * 2
const ARC = Math.PI * RADIUS
const PERIMETER = STRAIGHT * 2 + ARC * 2
const BAND = 44
const OUTER_R = RADIUS + BAND / 2
const INNER_R = RADIUS - BAND / 2

const SETUP_COLORS = ['#3B82F6', '#F97316', '#14B8A6', '#A855F7', '#EAB308', '#EC4899', '#22C55E', '#F43F5E']

type Point = { x: number; y: number }

function pointAt(distance: number): Point {
  let d = ((distance % PERIMETER) + PERIMETER) % PERIMETER
  const left = CX - HALF
  const right = CX + HALF
  const top = CY - RADIUS
  const bottom = CY + RADIUS

  if (d <= HALF) {
    return { x: CX - d, y: bottom }
  }
  d -= HALF
  if (d <= ARC) {
    const theta = Math.PI / 2 + d / RADIUS
    return { x: left + RADIUS * Math.cos(theta), y: CY + RADIUS * Math.sin(theta) }
  }
  d -= ARC
  if (d <= STRAIGHT) {
    return { x: left + d, y: top }
  }
  d -= STRAIGHT
  if (d <= ARC) {
    const theta = -Math.PI / 2 + d / RADIUS
    return { x: right + RADIUS * Math.cos(theta), y: CY + RADIUS * Math.sin(theta) }
  }
  d -= ARC
  return { x: right - d, y: bottom }
}

function gateDistance(index: number, nodeCount: number): number {
  return autoxGateFraction(index, nodeCount) * PERIMETER
}

function outwardAt(distance: number): Point {
  const before = pointAt(distance - 2)
  const after = pointAt(distance + 2)
  const tx = after.x - before.x
  const ty = after.y - before.y
  const len = Math.hypot(tx, ty) || 1
  return { x: ty / len, y: -tx / len }
}

function tangentAngle(distance: number): number {
  const before = pointAt(distance - 2)
  const after = pointAt(distance + 2)
  return Math.atan2(after.y - before.y, after.x - before.x)
}

function stadiumPath(radius: number): string {
  const left = CX - HALF
  const right = CX + HALF
  const top = CY - radius
  const bottom = CY + radius
  return [`M ${left} ${top}`, `H ${right}`, `A ${radius} ${radius} 0 0 1 ${right} ${bottom}`, `H ${left}`, `A ${radius} ${radius} 0 0 1 ${left} ${top}`, 'Z'].join(' ')
}

function sectionPath(start: number, end: number): string {
  const span = end - start
  const steps = Math.max(8, Math.round(span / 8))
  const points: string[] = []
  for (let i = 0; i <= steps; i++) {
    const p = pointAt(start + (span * i) / steps)
    points.push(`${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
  }
  return points.join(' ')
}

function chevronDistances(start: number, end: number): number[] {
  const span = end - start
  const inset = Math.min(36, span * 0.18)
  const usable = span - inset * 2
  if (usable < 24) {
    return [start + span / 2]
  }
  const count = Math.max(1, Math.round(usable / 110))
  return Array.from({ length: count }, (_, i) => start + inset + (usable * (i + 0.5)) / count)
}

function infieldLabel(distance: number): Point {
  const point = pointAt(distance)
  const outward = outwardAt(distance)
  return { x: point.x - outward.x * 78, y: point.y - outward.y * 78 }
}

export type AutoxPinStatus = {
  gateIndex: number
  assigned: boolean
  label: string
}

type Props = {
  nodeCount: number
  editable: boolean
  pins: AutoxPinStatus[]
  sections: Array<number | null>
  runningMs: number | null
  activeSection: number | null
  onAddNode: (insertAt: number) => void
  onPinClick: (gateIndex: number, event: MouseEvent<SVGGElement>) => void
}

export function AutoxTrackSvg(props: Props) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [hoverSection, setHoverSection] = useState<number | null>(null)
  const canAdd = props.editable && canAddAutoxNode(props.nodeCount)
  const sectionTotal = props.nodeCount + 1
  const liveRun = props.activeSection != null

  const sections = useMemo(() => {
    return Array.from({ length: sectionTotal }, (_, index) => {
      const start = gateDistance(index, props.nodeCount)
      const end = index === props.nodeCount ? PERIMETER : gateDistance(index + 1, props.nodeCount)
      const mid = (start + end) / 2
      return { index, start, end, mid, point: pointAt(mid) }
    })
  }, [props.nodeCount, sectionTotal])

  const pinByGate = useMemo(() => {
    const map = new Map<number, AutoxPinStatus>()
    for (const pin of props.pins) {
      map.set(pin.gateIndex, pin)
    }
    return map
  }, [props.pins])

  return (
    <svg ref={svgRef} className="autox-track" viewBox="-24 -48 848 616" onPointerLeave={() => setHoverSection(null)}>
      {sections.map((section) => {
        const done = props.sections[section.index] != null
        const active = props.activeSection === section.index
        const color = liveRun
          ? done
            ? '#22C55E'
            : active
              ? '#3B82F6'
              : '#FFFFFF'
          : SETUP_COLORS[section.index % SETUP_COLORS.length]
        const opacity = liveRun ? (done ? 0.45 : active ? 0.9 : 0.05) : 0.22
        return (
          <path
            key={`band-${section.index}`}
            d={sectionPath(section.start, section.end)}
            fill="none"
            stroke={color}
            strokeOpacity={opacity}
            strokeWidth={BAND}
            strokeLinecap="butt"
          />
        )
      })}
      <path d={stadiumPath(OUTER_R)} className="autox-track-outer" />
      <path d={stadiumPath(INNER_R)} className="autox-track-inner" />
      {sections.flatMap((section) =>
        chevronDistances(section.start, section.end).map((distance) => {
          const p = pointAt(distance)
          const deg = (tangentAngle(distance) * 180) / Math.PI
          return (
            <path
              key={`chev-${section.index}-${distance.toFixed(1)}`}
              d="M -5 -6 L 4 0 L -5 6"
              className="autox-chevron"
              transform={`translate(${p.x} ${p.y}) rotate(${deg})`}
            />
          )
        })
      )}
      {Array.from({ length: 6 }, (_, row) =>
        Array.from({ length: 2 }, (_, col) => {
          const light = (row + col) % 2 === 0
          return (
            <rect
              key={`sf-${row}-${col}`}
              x={392.7 + col * 7.3}
              y={378 + row * 7.333}
              width={7.3}
              height={7.333}
              fill={light ? '#ffffff' : '#111111'}
            />
          )
        })
      )}
      {canAdd &&
        sections.map((section) => {
          const hovered = hoverSection === section.index
          return (
            <g
              key={`add-${section.index}`}
              className={`autox-add${hovered ? ' hover' : ''}`}
              onPointerEnter={() => setHoverSection(section.index)}
              onPointerLeave={() => setHoverSection((current) => (current === section.index ? null : current))}
              onClick={(event) => {
                event.stopPropagation()
                props.onAddNode(section.index + 1)
                setHoverSection(null)
              }}
            >
              <circle cx={section.point.x} cy={section.point.y} r="13" className="autox-add-dot" />
              <path
                d={`M ${section.point.x - 5} ${section.point.y} H ${section.point.x + 5} M ${section.point.x} ${section.point.y - 5} V ${section.point.y + 5}`}
                className="autox-add-plus"
              />
              {hovered && (() => {
                const out = outwardAt(section.mid)
                const tipW = 188
                const tipH = 28
                const tipX = Math.min(
                  808 - tipW,
                  Math.max(-16, section.point.x + out.x * 36 - (out.x < -0.35 ? tipW : out.x > 0.35 ? 0 : tipW / 2))
                )
                const tipY = Math.min(
                  552 - tipH,
                  Math.max(-40, section.point.y + out.y * 36 - (out.y < -0.35 ? tipH : out.y > 0.35 ? 0 : tipH / 2))
                )
                return (
                  <g className="autox-add-tip" pointerEvents="none">
                    <rect x={tipX} y={tipY} width={tipW} height={tipH} rx="8" />
                    <text x={tipX + 10} y={tipY + 18}>
                      {`Add node · splits S${section.index + 1} in two`}
                    </text>
                  </g>
                )
              })()}
            </g>
          )
        })}
      {Array.from({ length: props.nodeCount + 1 }, (_, gateIndex) => {
        const distance = gateDistance(gateIndex, props.nodeCount)
        const p = pointAt(distance)
        const pin = pinByGate.get(gateIndex)
        const assigned = pin?.assigned === true
        const status = assigned ? 'ok' : 'need'
        if (gateIndex === 0) {
          return (
            <g
              key="sf"
              className={`autox-pin ${status}`}
              onClick={(event) => {
                event.stopPropagation()
                props.onPinClick(0, event)
              }}
            >
              <line x1={p.x} y1={p.y + BAND / 2} x2={p.x} y2={p.y + 39} className="autox-leader" />
              <rect x={p.x - 22} y={p.y + 39} width="44" height="26" rx="13" className="autox-sf-pill" />
              <text x={p.x} y={p.y + 56} textAnchor="middle" className="autox-pin-label">
                S/F
              </text>
              <text x={p.x} y={p.y + 82} textAnchor="middle" className="autox-pin-code">
                {pin?.label ?? 'Assign'}
              </text>
            </g>
          )
        }
        const out = outwardAt(distance)
        const pinPoint = { x: p.x + out.x * 68, y: p.y + out.y * 68 }
        const codePoint = { x: pinPoint.x + out.x * 24, y: pinPoint.y + out.y * 24 }
        return (
          <g
            key={`n${gateIndex}`}
            className={`autox-pin ${status}`}
            onClick={(event) => {
              event.stopPropagation()
              props.onPinClick(gateIndex, event)
            }}
          >
            <line
              x1={p.x + out.x * (BAND / 2)}
              y1={p.y + out.y * (BAND / 2)}
              x2={pinPoint.x - out.x * 16}
              y2={pinPoint.y - out.y * 16}
              className="autox-leader"
            />
            <circle cx={pinPoint.x} cy={pinPoint.y} r="16" className="autox-pin-dot" />
            <text x={pinPoint.x} y={pinPoint.y + 5} textAnchor="middle" className="autox-pin-label">
              {gateIndex}
            </text>
            <text x={codePoint.x} y={codePoint.y + 4} textAnchor="middle" className="autox-pin-code">
              {pin?.label ?? 'Assign'}
            </text>
          </g>
        )
      })}
      {sections.map((section) => {
        const live = props.activeSection === section.index && props.runningMs != null
        const ms = props.sections[section.index] ?? null
        const labelAt = infieldLabel(section.mid)
        if (liveRun) {
          const tone = ms != null ? 'done' : live ? 'live' : 'wait'
          const text =
            ms != null
              ? `S${section.index + 1}  ${formatAutoxTime(ms)}`
              : live
                ? `S${section.index + 1}  ${formatAutoxTime(props.runningMs)}`
                : `S${section.index + 1}  —`
          return (
            <text
              key={`sec-${section.index}`}
              x={labelAt.x}
              y={labelAt.y + 5}
              textAnchor="middle"
              className={`autox-section-time ${tone}`}
            >
              {text}
            </text>
          )
        }
        return (
          <text
            key={`sec-${section.index}`}
            x={labelAt.x}
            y={labelAt.y + 4}
            textAnchor="middle"
            className="autox-section-label"
            fill={SETUP_COLORS[section.index % SETUP_COLORS.length]}
          >
            {`S${section.index + 1}`}
          </text>
        )
      })}
    </svg>
  )
}
