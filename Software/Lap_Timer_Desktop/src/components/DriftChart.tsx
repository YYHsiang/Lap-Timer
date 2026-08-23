import { useMemo } from 'react'
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import { fitLineEndpoints, ransacLinear } from '@/lib/ransacLinear'

export type DriftPoint = { tSec: number; deltaUs: number }

export type DriftSeriesInput = {
  deviceCode: string
  points: DriftPoint[]
  color: string
}

type DriftChartProps = {
  series: DriftSeriesInput[]
  hiddenSeries: ReadonlySet<string>
  onToggleSeries: (deviceCode: string) => void
}

export function DriftChart({ series, hiddenSeries, onToggleSeries }: DriftChartProps) {
  const fits = useMemo(() => {
    const out: Record<string, ReturnType<typeof ransacLinear>> = {}
    for (const s of series) {
      const pts = s.points.map((p) => ({ x: p.tSec, y: p.deltaUs }))
      out[s.deviceCode] = ransacLinear(pts)
    }
    return out
  }, [series])

  const fitLines = useMemo(() => {
    const out: Record<string, { tSec: number; deltaUs: number }[]> = {}
    for (const s of series) {
      const fit = fits[s.deviceCode]
      if (!fit || s.points.length === 0) {
        out[s.deviceCode] = []
        continue
      }
      const xs = s.points.map((p) => p.tSec)
      const xMin = Math.min(...xs)
      const xMax = Math.max(...xs)
      out[s.deviceCode] = fitLineEndpoints(fit, xMin, xMax).map((p) => ({
        tSec: p.x,
        deltaUs: p.y
      }))
    }
    return out
  }, [series, fits])

  const visibleSeries = series.filter((s) => !hiddenSeries.has(s.deviceCode))
  const hasPoints = series.some((s) => s.points.length > 0)

  if (!hasPoints) {
    return (
      <div className="time-sync-drift-chart time-sync-drift-chart-empty">
        <p className="muted">Enable Continuous and wait for samples to plot drift.</p>
      </div>
    )
  }

  return (
    <div className="time-sync-drift-chart">
      <div className="time-sync-drift-kpi">
        {series.map((s) => {
          const hidden = hiddenSeries.has(s.deviceCode)
          const fit = fits[s.deviceCode]
          const drift =
            fit && s.points.length >= 3
              ? `${fit.slope >= 0 ? '+' : ''}${fit.slope.toFixed(1)} µs/s`
              : '—'
          return (
            <span
              key={s.deviceCode}
              className={`time-sync-drift-kpi-item${hidden ? ' is-hidden' : ''}`}
            >
              <span className="time-sync-drift-kpi-swatch" style={{ background: s.color }} />
              <strong>{s.deviceCode}</strong> {drift}
              {fit ? ` (n=${fit.total})` : ''}
            </span>
          )
        })}
      </div>

      <ResponsiveContainer width="100%" height={240}>
        <ComposedChart margin={{ top: 8, right: 16, bottom: 8, left: 8 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle, #333)" />
          <XAxis
            type="number"
            dataKey="tSec"
            name="t"
            unit=" s"
            tick={{ fill: 'var(--text-muted, #888)', fontSize: 11 }}
            label={{ value: 't (s)', position: 'insideBottom', offset: -4, fontSize: 11 }}
          />
          <YAxis
            type="number"
            dataKey="deltaUs"
            name="Δ"
            unit=" µs"
            tick={{ fill: 'var(--text-muted, #888)', fontSize: 11 }}
            label={{
              value: 'Δ (µs)',
              angle: -90,
              position: 'insideLeft',
              fontSize: 11
            }}
          />
          <Tooltip
            formatter={(value: number) => [`${value.toFixed(3)} µs`, 'Δ']}
            labelFormatter={(label) => `t = ${Number(label).toFixed(2)} s`}
          />
          {visibleSeries.map((s) => (
            <Scatter
              key={s.deviceCode}
              name={s.deviceCode}
              data={s.points.map((p) => ({ tSec: p.tSec, deltaUs: p.deltaUs }))}
              fill={s.color}
              line={false}
            />
          ))}
          {visibleSeries.map((s) => {
            const line = fitLines[s.deviceCode]
            if (line.length < 2) {
              return null
            }
            return (
              <Line
                key={`${s.deviceCode}-fit`}
                name={`${s.deviceCode} fit`}
                data={line}
                dataKey="deltaUs"
                stroke={s.color}
                strokeWidth={2}
                strokeDasharray="6 4"
                dot={false}
                legendType="none"
                isAnimationActive={false}
              />
            )
          })}
        </ComposedChart>
      </ResponsiveContainer>

      <div className="time-sync-drift-legend">
        {series.map((s) => {
          const off = hiddenSeries.has(s.deviceCode)
          return (
            <button
              key={s.deviceCode}
              type="button"
              className={`time-sync-drift-legend-item${off ? ' is-off' : ''}`}
              onClick={() => onToggleSeries(s.deviceCode)}
            >
              <span className="time-sync-drift-kpi-swatch" style={{ background: s.color }} />
              {s.deviceCode}
            </button>
          )
        })}
      </div>
    </div>
  )
}
