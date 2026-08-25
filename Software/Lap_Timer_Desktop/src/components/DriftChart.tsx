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
import { computeDriftFitStats, type DriftFitStats } from '@/lib/driftFitStats'
import { fitLineEndpoints } from '@/lib/ransacLinear'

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
  intervalSec?: number
  /** Optional map of deviceCode → ready badge override label */
  badgeByDevice?: Record<string, string>
  /** Edge timestamp domain for this plot (raw vs drift-compensated). */
  stampDomain?: 'raw' | 'compensated'
}

export function DriftChart({
  series,
  hiddenSeries,
  onToggleSeries,
  intervalSec = 3,
  badgeByDevice,
  stampDomain
}: DriftChartProps) {
  const stats = useMemo(() => {
    const out: Record<string, DriftFitStats | null> = {}
    for (const s of series) {
      out[s.deviceCode] = computeDriftFitStats(s.points, intervalSec)
    }
    return out
  }, [series, intervalSec])

  const fitLines = useMemo(() => {
    const out: Record<string, { tSec: number; deltaUs: number }[]> = {}
    for (const s of series) {
      const st = stats[s.deviceCode]
      if (!st || s.points.length === 0) {
        out[s.deviceCode] = []
        continue
      }
      const xs = s.points.map((p) => p.tSec)
      const xMin = Math.min(...xs)
      const xMax = Math.max(...xs)
      out[s.deviceCode] = fitLineEndpoints(
        { slope: st.slope, intercept: st.intercept, inlierCount: st.inlierCount, total: st.total },
        xMin,
        xMax
      ).map((p) => ({
        tSec: p.x,
        deltaUs: p.y
      }))
    }
    return out
  }, [series, stats])

  const visibleSeries = series.filter((s) => !hiddenSeries.has(s.deviceCode))
  const hasPoints = series.some((s) => s.points.length > 0)

  if (!hasPoints) {
    return (
      <div className="time-sync-drift-chart time-sync-drift-chart-empty">
        {stampDomain ? (
          <p className="muted time-sync-stamp-note time-sync-drift-chart-domain">
            Plot timestamps:{' '}
            <span className={`time-sync-stamp-domain is-${stampDomain}`}>{stampDomain}</span>
            {stampDomain === 'compensated'
              ? ' — Compensated wall time (ts_us); equals raw when no drift is stored.'
              : ' — Raw wall time (ts_us_raw) for offset sync / drift measuring.'}
          </p>
        ) : null}
        <p className="muted">Enable Continuous and wait for samples to plot drift.</p>
      </div>
    )
  }

  return (
    <div className="time-sync-drift-chart">
      {stampDomain ? (
        <p className="muted time-sync-stamp-note time-sync-drift-chart-domain">
          Plot timestamps:{' '}
          <span className={`time-sync-stamp-domain is-${stampDomain}`}>{stampDomain}</span>
          {stampDomain === 'compensated'
            ? ' — Compensated wall time (ts_us); equals raw when no drift is stored.'
            : ' — Raw wall time (ts_us_raw) for offset sync / drift measuring.'}
        </p>
      ) : null}
      <div className="time-sync-drift-kpi">
        {series.map((s) => {
          const hidden = hiddenSeries.has(s.deviceCode)
          const st = stats[s.deviceCode]
          const drift =
            st && s.points.length >= 3
              ? `${st.slope >= 0 ? '+' : ''}${st.slope.toFixed(3)} µs/s`
              : '—'
          const badge =
            badgeByDevice?.[s.deviceCode] ??
            (st?.ready3dp ? 'Precise ready' : st?.readyQuick ? 'Quick' : '')
          return (
            <span
              key={s.deviceCode}
              className={`time-sync-drift-kpi-item${hidden ? ' is-hidden' : ''}`}
            >
              <span className="time-sync-drift-kpi-swatch" style={{ background: s.color }} />
              <strong>{s.deviceCode}</strong> {drift}
              {st ? ` (n=${st.total}` : ''}
              {st && Number.isFinite(st.slopeSe) ? `, SE ${st.slopeSe.toFixed(4)}` : ''}
              {st ? ')' : ''}
              {badge ? <span className="time-sync-drift-badge"> {badge}</span> : null}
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
