import { formatSsUuu, type SkidpadTimes } from '@/lib/skidpadRun'

export type SensorUiState = 'unassigned' | 'assigned' | 'offline'

type Props = {
  times: SkidpadTimes
  runningMs: number | null
  activeSlot: 'r1' | 'r2' | 'l1' | 'l2' | null
  sensorState: SensorUiState
  sensorLabel: string
  onSensorClick: () => void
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
}) {
  const { x, y, top, mid, bot, topActive, midEmphasis, botActive, dimTop, dimMid, dimBot } = props
  return (
    <g transform={`translate(${x}, ${y})`} className="skidpad-time-stack">
      <text
        y={-36}
        textAnchor="middle"
        className={`skidpad-time-sm${topActive ? ' live' : ''}${dimTop ? ' dim' : ''}`}
      >
        {top}
      </text>
      <text
        y={8}
        textAnchor="middle"
        className={`skidpad-time-lg${midEmphasis ? ' emphasis' : ''}${dimMid ? ' dim' : ''}`}
      >
        {mid}
      </text>
      <text
        y={52}
        textAnchor="middle"
        className={`skidpad-time-sm${botActive ? ' live' : ''}${dimBot ? ' dim' : ''}`}
      >
        {bot}
      </text>
    </g>
  )
}

export function SkidpadTrackSvg({
  times,
  runningMs,
  activeSlot,
  sensorState,
  sensorLabel,
  onSensorClick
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

  // ∞ geometry: each outer ring tangent to the near mid-lane wall.
  // Short mid-lane stubs so circles dominate the viewBox.
  const midX = 500
  const cy = 320
  const outerR = 210
  const innerR = 148
  const laneHalf = 30
  const laneLeft = midX - laneHalf
  const laneRight = midX + laneHalf
  const leftCx = midX + laneHalf - outerR
  const rightCx = midX - laneHalf + outerR
  const laneExt = 28
  const laneTop = cy - outerR - laneExt
  const laneBot = cy + outerR + laneExt

  return (
    <svg
      className="skidpad-track-svg"
      viewBox="0 0 1000 660"
      role="img"
      aria-label="Formula Student Skidpad infinity track with mid lane"
    >
      <defs>
        <pattern
          id="skidpad-checkered"
          patternUnits="userSpaceOnUse"
          width="10"
          height="10"
          patternTransform="translate(-5 -5)"
        >
          <rect width="5" height="5" className="skidpad-check-a" />
          <rect x="5" y="5" width="5" height="5" className="skidpad-check-a" />
          <rect x="5" width="5" height="5" className="skidpad-check-b" />
          <rect y="5" width="5" height="5" className="skidpad-check-b" />
        </pattern>
      </defs>

      <line x1={laneLeft} y1={laneTop} x2={laneLeft} y2={laneBot} className="skidpad-track-stroke" />
      <line
        x1={laneRight}
        y1={laneTop}
        x2={laneRight}
        y2={laneBot}
        className="skidpad-track-stroke"
      />

      <circle cx={leftCx} cy={cy} r={outerR} className="skidpad-track-stroke" />
      <circle cx={rightCx} cy={cy} r={outerR} className="skidpad-track-stroke" />
      <circle cx={leftCx} cy={cy} r={innerR} className="skidpad-track-stroke" />
      <circle cx={rightCx} cy={cy} r={innerR} className="skidpad-track-stroke" />

      <rect
        x={midX - 36}
        y={cy - 7}
        width={72}
        height={14}
        fill="url(#skidpad-checkered)"
        className="skidpad-sf-bar"
        rx={1}
      />

      <text x={leftCx} y={cy - outerR - 22} textAnchor="middle" className="skidpad-side-label">
        LEFT
      </text>
      <text x={rightCx} y={cy - outerR - 22} textAnchor="middle" className="skidpad-side-label">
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
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onSensorClick()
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
