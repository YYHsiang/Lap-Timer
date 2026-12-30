import { useState, type ReactNode } from 'react'
import { useAppStore } from '@/store/appStore'

/** Top bar of both timer modes. `children` holds the items only one mode has. */
export function TimerStatusBar(props: {
  mode: string
  runLabel: string
  debounceMs: number
  onDebounceChange: (debounceMs: number) => void
  children?: ReactNode
}) {
  const showTimerChooser = useAppStore((s) => s.showTimerChooser)
  /** Text being typed. Null shows the saved value. */
  const [draft, setDraft] = useState<string | null>(null)

  return (
    <div className="skidpad-status-bar">
      <button type="button" className="ghost timer-back" onClick={showTimerChooser}>
        ← All modes
      </button>
      <strong className="timer-mode-name">{props.mode}</strong>
      <span>
        Run: <strong>{props.runLabel}</strong>
      </span>
      {props.children}
      <label className="skidpad-debounce">
        Debounce
        <input
          type="text"
          inputMode="numeric"
          aria-label="Debounce milliseconds"
          value={draft ?? String(props.debounceMs)}
          onBlur={() => setDraft(null)}
          onChange={(event) => {
            const value = event.target.value
            setDraft(value)
            if (/^\d+$/.test(value) && Number(value) !== props.debounceMs) {
              props.onDebounceChange(Number(value))
            }
          }}
        />
        ms
      </label>
    </div>
  )
}
