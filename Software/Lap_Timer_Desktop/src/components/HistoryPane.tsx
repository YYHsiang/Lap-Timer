import { useState, type ReactNode } from 'react'

/** Right side of both timer modes: finished times, or every gate edge. */
export function HistoryPane(props: { flashKey: number; history: ReactNode; raw: ReactNode }) {
  const [pane, setPane] = useState<'history' | 'raw'>('history')
  return (
    <aside className="skidpad-history-pane" data-flash={props.flashKey}>
      <div className="time-sync-capsule skidpad-pane-switch">
        <button type="button" className={pane === 'history' ? 'active' : ''} onClick={() => setPane('history')}>
          Time History
        </button>
        <button type="button" className={pane === 'raw' ? 'active' : ''} onClick={() => setPane('raw')}>
          Raw data
        </button>
      </div>
      <div className="skidpad-history-scroll">{pane === 'history' ? props.history : props.raw}</div>
    </aside>
  )
}
