import type { SyntheticEvent } from 'react'
import diagramUrl from '@/assets/skidpad-diagram.svg'
import { formatSsUuu, type F1RowTones, type F1TimeTone, type SkidpadTimes } from '@/lib/skidpadRun'

export type SensorUiState = 'unassigned' | 'assigned' | 'offline'

type Props = {
  times: SkidpadTimes
  runningMs: number | null
  activeSlot: 'r1' | 'r2' | 'l1' | 'l2' | null
  sensorState: SensorUiState
  sensorLabel: string
  /** From a click or from Enter and Space. */
  onSensorClick: (event: SyntheticEvent<SVGGElement>) => void
  /** Set when the run is finished. Live laps stay blue, white, and orange. */
  tones?: F1RowTones | null
}

function TimeStack(props: {
  x: number
  y: number
  top: string
  mid: string
  bot: string
  topActive?: boolean
  midEmphasis?: boolean
  botActive?: boolean
  dimTop?: boolean
  dimMid?: boolean
  dimBot?: boolean
  topTone?: F1TimeTone | null
  midTone?: F1TimeTone | null
  botTone?: F1TimeTone | null
}) {
  const { x, y, top, mid, bot, topActive, midEmphasis, botActive, dimTop, dimMid, dimBot, topTone, midTone, botTone } =
    props
  return (
    <g transform={`translate(${x}, ${y})`} className="skidpad-time-stack">
      <text
        y={-36}
        textAnchor="middle"
        className={`skidpad-time-sm${toneClass(topTone)}${topActive ? ' live' : ''}${dimTop ? ' dim' : ''}`}
      >
        {top}
      </text>
      <text
        y={8}
        textAnchor="middle"
        className={`skidpad-time-lg${toneClass(midTone)}${!midTone && midEmphasis ? ' emphasis' : ''}${dimMid ? ' dim' : ''}`}
      >
        {mid}
      </text>
      <text
        y={52}
        textAnchor="middle"
        className={`skidpad-time-sm${toneClass(botTone)}${botActive ? ' live' : ''}${dimBot ? ' dim' : ''}`}
      >
        {bot}
      </text>
    </g>
  )
}

function toneClass(tone: F1TimeTone | null | undefined): string {
  return tone ? ` skidpad-time ${tone}` : ''
}

export function SkidpadTrackSvg({
  times,
  runningMs,
  activeSlot,
  sensorState,
  sensorLabel,
  onSensorClick,
  tones
}: Props) {
  const r1 =
    activeSlot === 'r1' && runningMs != null ? formatSsUuu(runningMs) : formatSsUuu(times.right1Ms)
  const r2 =
    activeSlot === 'r2' && runningMs != null ? formatSsUuu(runningMs) : formatSsUuu(times.right2Ms)
  const l1 =
    activeSlot === 'l1' && runningMs != null ? formatSsUuu(runningMs) : formatSsUuu(times.left1Ms)
  const l2 =
    activeSlot === 'l2' && runningMs != null ? formatSsUuu(runningMs) : formatSsUuu(times.left2Ms)
  const avgR = formatSsUuu(times.avgRightMs)
  const avgL = formatSsUuu(times.avgLeftMs)

  // Circle centers in the exported skidpad_diagram.svg (viewBox 650×455).
  const diagramW = 650
  const diagramH = 455
  const diagramLeftCx = 185.457
  const diagramRightCx = 464.265
  const diagramCy = 238.804
  const diagramRingTop = 66.35
  const midX = 500
  const cy = 320
  const leftCx = 320
  const rightCx = 680
  const scale = (rightCx - leftCx) / (diagramRightCx - diagramLeftCx)
  const diagramX = leftCx - diagramLeftCx * scale
  const diagramY = cy - diagramCy * scale
  const labelY = diagramY + diagramRingTop * scale - 10

  return (
    <svg
      className="skidpad-track-svg"
      viewBox="0 0 1000 660"
      role="img"
      aria-label="Formula Student Skidpad cone figure-eight"
    >
      <image
        href={diagramUrl}
        x={diagramX}
        y={diagramY}
        width={diagramW * scale}
        height={diagramH * scale}
      />

      <text x={leftCx} y={labelY} textAnchor="middle" className="skidpad-side-label">
        LEFT
      </text>
      <text x={rightCx} y={labelY} textAnchor="middle" className="skidpad-side-label">
        RIGHT
      </text>

      <TimeStack
        x={leftCx}
        y={cy}
        top={l1}
        mid={avgL}
        bot={l2}
        topActive={activeSlot === 'l1'}
        botActive={activeSlot === 'l2'}
        midEmphasis={times.avgLeftMs != null}
        dimTop={times.left1Ms == null && activeSlot !== 'l1'}
        dimMid={times.avgLeftMs == null}
        dimBot={times.left2Ms == null && activeSlot !== 'l2'}
        topTone={tones?.left1Ms}
        midTone={tones?.avgLeftMs}
        botTone={tones?.left2Ms}
      />
      <TimeStack
        x={rightCx}
        y={cy}
        top={r1}
        mid={avgR}
        bot={r2}
        topActive={activeSlot === 'r1'}
        botActive={activeSlot === 'r2'}
        midEmphasis={times.avgRightMs != null}
        topTone={tones?.right1Ms}
        midTone={tones?.avgRightMs}
        botTone={tones?.right2Ms}
        dimTop={times.right1Ms == null && activeSlot !== 'r1'}
        dimMid={times.avgRightMs == null}
        dimBot={times.right2Ms == null && activeSlot !== 'r2'}
      />

      {/* Sensor icon — right of S/F checkered bar */}
      <g
        className={`skidpad-sensor skidpad-sensor--${sensorState}`}
        transform={`translate(${midX + 58}, ${cy})`}
        onClick={onSensorClick}
        role="button"
        tabIndex={0}
        aria-label={sensorState === 'unassigned' ? 'Assign start/finish photoeye' : `Start/finish photoeye ${sensorLabel}`}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onSensorClick(e)
          }
        }}
      >
        <rect x={-28} y={-22} width={56} height={52} fill="transparent" />
        <circle r={5} className="skidpad-sensor-core" />
        {/* Left ripples */}
        <path d="M -11 -9 A 11 11 0 0 0 -11 9" className="skidpad-sensor-wave" />
        <path d="M -17 -13 A 17 17 0 0 0 -17 13" className="skidpad-sensor-wave" />
        <path d="M -23 -17 A 23 23 0 0 0 -23 17" className="skidpad-sensor-wave" />
        {/* Right ripples */}
        <path d="M 11 -9 A 11 11 0 0 1 11 9" className="skidpad-sensor-wave" />
        <path d="M 17 -13 A 17 17 0 0 1 17 13" className="skidpad-sensor-wave" />
        <path d="M 23 -17 A 23 23 0 0 1 23 17" className="skidpad-sensor-wave" />
        <text y={34} textAnchor="middle" className="skidpad-sensor-label">
          {sensorLabel || 'SENSOR'}
        </text>
      </g>
    </svg>
  )
}
