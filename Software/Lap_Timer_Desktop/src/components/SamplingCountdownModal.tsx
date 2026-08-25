import { DriftChart, type DriftSeriesInput } from '@/components/DriftChart'

export type SampleModalPhase = 'measuring' | 'review' | 'applying' | 'success'

type SamplingCountdownModalProps = {
  open: boolean
  phase: SampleModalPhase
  presetLabel: string
  remainingMs: number
  statsLine: string
  series: DriftSeriesInput[]
  hiddenSeries: ReadonlySet<string>
  onToggleSeries: (deviceCode: string) => void
  intervalSec?: number
  stampDomain?: 'raw' | 'compensated'
  onCancel: () => void
  onApply: () => void
  onDiscard: () => void
  onSuccessDone: () => void
}

function formatMmSs(ms: number): string {
  const sec = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function SamplingCountdownModal({
  open,
  phase,
  presetLabel,
  remainingMs,
  statsLine,
  series,
  hiddenSeries,
  onToggleSeries,
  intervalSec = 3,
  stampDomain = 'raw',
  onCancel,
  onApply,
  onDiscard,
  onSuccessDone
}: SamplingCountdownModalProps) {
  if (!open) {
    return null
  }

  const title =
    phase === 'measuring'
      ? `Measuring drift — ${presetLabel}`
      : phase === 'review'
        ? 'Measurement complete'
        : phase === 'applying'
          ? 'Applying compensation…'
          : 'Compensation applied'

  return (
    <div className="time-sync-sample-modal-backdrop" role="presentation">
      <div
        className={`time-sync-sample-modal${phase === 'success' ? ' is-success' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <h3>{title}</h3>

        {phase === 'measuring' ? (
          <p className="time-sync-sample-countdown">{formatMmSs(remainingMs)} remaining</p>
        ) : null}

        {phase === 'success' ? (
          <div className="time-sync-sample-success" aria-hidden>
            <span className="time-sync-sample-success-check">✓</span>
            <p className="muted">Slave acknowledged. Drift stored on SD.</p>
          </div>
        ) : null}

        {phase === 'applying' ? (
          <p className="muted time-sync-sample-stats">Waiting for slave sync_drift_applied ACK…</p>
        ) : null}

        {phase === 'measuring' || phase === 'review' ? (
          <>
            <p className="muted time-sync-sample-stats">{statsLine || '\u00a0'}</p>
            <div className="time-sync-sample-chart">
              <DriftChart
                series={series}
                hiddenSeries={hiddenSeries}
                onToggleSeries={onToggleSeries}
                intervalSec={intervalSec}
                stampDomain={stampDomain}
              />
            </div>
          </>
        ) : null}

        {phase === 'measuring' ? (
          <button type="button" className="primary" onClick={onCancel}>
            Cancel sampling
          </button>
        ) : null}

        {phase === 'review' ? (
          <div className="time-sync-sample-actions">
            <button type="button" className="primary" onClick={onApply}>
              Apply compensation
            </button>
            <button type="button" className="ghost" onClick={onDiscard}>
              Discard
            </button>
          </div>
        ) : null}

        {phase === 'success' ? (
          <button type="button" className="primary" onClick={onSuccessDone}>
            Done
          </button>
        ) : null}
      </div>
    </div>
  )
}
