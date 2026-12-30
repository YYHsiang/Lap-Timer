import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { deriveLoraConnected, formatDeviceCodeForDisplay, useAppStore, type Device } from '@/store/appStore'

export type PopoverAnchor = { x: number; y: number }

const MARGIN = 8

/** Mouse clicks open at the pointer. Keyboard clicks have no pointer, so they open at the control. */
export function popoverAnchor(event: SyntheticEvent<Element>, pane: HTMLElement): PopoverAnchor {
  const box = pane.getBoundingClientRect()
  const native = event.nativeEvent
  if (native instanceof MouseEvent && native.detail > 0) {
    return { x: native.clientX - box.left + 12, y: native.clientY - box.top - 12 }
  }
  const target = event.currentTarget.getBoundingClientRect()
  return { x: target.right - box.left + MARGIN, y: target.top - box.top }
}

/** Picks the photoeye for one gate. Its parent must be positioned, and is the area it stays inside. */
export function PhotoeyePopover(props: {
  title: string
  description: string
  anchor: PopoverAnchor
  slaves: Device[]
  selectedCode: string | null
  /** Text such as `In use · Node 2` when another gate has this photoeye. */
  usedLabel?: (device: Device) => string | null
  /** Clicks on these controls do not close the popover, because they move it to another gate. */
  openerSelector: string
  onPick: (device: Device) => void
  onClose: () => void
  footer?: ReactNode
}) {
  const { anchor, onClose, openerSelector } = props
  const linkIntervalMs = useAppStore((s) => s.appSettings.linkCheckIntervalMs)
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState(anchor)

  useLayoutEffect(() => {
    const self = ref.current
    const pane = self?.offsetParent
    if (!self || !pane) {
      return
    }
    setPosition({
      x: Math.max(MARGIN, Math.min(anchor.x, pane.clientWidth - self.offsetWidth - MARGIN)),
      y: Math.max(MARGIN, Math.min(anchor.y, pane.clientHeight - self.offsetHeight - MARGIN))
    })
  }, [anchor])

  useEffect(() => {
    const before = document.activeElement
    const first =
      ref.current?.querySelector<HTMLElement>('button.selected') ??
      ref.current?.querySelector<HTMLElement>('button:not(:disabled)')
    first?.focus({ preventScroll: true })
    return () => {
      const stillInside = document.activeElement === document.body || document.activeElement == null
      if (stillInside && (before instanceof HTMLElement || before instanceof SVGElement)) {
        before.focus({ preventScroll: true })
      }
    }
  }, [anchor])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element) || ref.current?.contains(target) || target.closest(openerSelector)) {
        return
      }
      onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose, openerSelector])

  return (
    <div
      ref={ref}
      className="photoeye-popover"
      style={{ left: position.x, top: position.y }}
      role="dialog"
      aria-label={`${props.title} photoeye`}
    >
      <h2>{props.title}</h2>
      <p>{props.description}</p>
      {props.slaves.length === 0 ? (
        <p className="muted">No ready slaves — add/join a slave on Devices first.</p>
      ) : (
        <ul>
          {props.slaves.map((device) => {
            const used = props.usedLabel?.(device) ?? null
            const online = deriveLoraConnected(device, Date.now(), linkIntervalMs)
            return (
              <li key={device.deviceCode}>
                <button
                  type="button"
                  className={device.deviceCode === props.selectedCode ? 'selected' : ''}
                  disabled={used != null}
                  onClick={() => props.onPick(device)}
                >
                  <span className={`dot ${online ? 'ok' : 'off'}`} />
                  <span className="code">{formatDeviceCodeForDisplay(device.deviceCode)}</span>
                  <span className={used == null && online ? 'ok' : 'muted'}>
                    {used ?? (online ? 'LoRa OK' : 'LoRa stale')}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {props.footer}
    </div>
  )
}
