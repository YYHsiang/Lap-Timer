import { useAppStore } from '@/store/appStore'

export function LogsView() {
  const events = useAppStore((s) => s.events)
  const eventLogPath = useAppStore((s) => s.eventLogPath)

  return (
    <div className="logs-view">
      <p className="logs-file-path">
        Log file <span>{eventLogPath || '…'}</span>
      </p>
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Event</th>
            <th>Device</th>
            <th>RSSI</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          {[...events].reverse().map((e, i) => (
            <tr key={i}>
              <td>{String(e.ts ?? '')}</td>
              <td>{String(e.evt ?? '')}</td>
              <td>
                {typeof e.device_code === 'string' ? String(e.device_code).slice(0, 8) : '—'}
              </td>
              <td>{e.rssi != null ? String(e.rssi) : '—'}</td>
              <td style={{ fontFamily: 'var(--mono)', fontSize: '0.75rem' }}>
                {JSON.stringify(e).slice(0, 80)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {events.length === 0 && (
        <p style={{ color: 'var(--text-muted)' }}>Connect master USB to stream NDJSON logs.</p>
      )}
    </div>
  )
}
