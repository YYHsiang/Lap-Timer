import { deltaUsNumber } from '@/lib/lapTimerTime'

export type PcTimeAck =
  | { ok: true; wall?: string; tsUs?: string }
  | { ok: false; reason: string }

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0')
}

/** Local wall clock with milliseconds, for the live PC readout. */
export function formatPcClock(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1, 2)}-${pad(now.getDate(), 2)} ${pad(now.getHours(), 2)}:${pad(now.getMinutes(), 2)}:${pad(now.getSeconds(), 2)}.${pad(now.getMilliseconds(), 3)}`
}

/** `YYYY-MM-DD HH:MM:SS.uuuuuu` from a local Date and an explicit microsecond field. */
export function formatLocalTsUs(now: Date, us: number): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1, 2)}-${pad(now.getDate(), 2)} ${pad(now.getHours(), 2)}:${pad(now.getMinutes(), 2)}:${pad(now.getSeconds(), 2)}.${pad(us, 6)}`
}

/**
 * Sample once. Milliseconds come from Date.getMilliseconds(); the firmware
 * field is microseconds, so the last three digits stay 0.
 */
export function buildPcTimeSet(now = new Date()): { cmd: string; sentTsUs: string } {
  const us = now.getMilliseconds() * 1000
  const cmd = `time set ${now.getFullYear()} ${now.getMonth() + 1} ${now.getDate()} ${now.getHours()} ${now.getMinutes()} ${now.getSeconds()} ${us}`
  return { cmd, sentTsUs: formatLocalTsUs(now, us) }
}

/** ACK − sent, compact. Null when either stamp is not a ts_us string. */
export function formatAckDelta(ackTsUs: string, sentTsUs: string): string | null {
  const us = deltaUsNumber(ackTsUs, sentTsUs)
  if (us == null) {
    return null
  }
  if (us === 0) {
    return '0 µs'
  }
  const sign = us > 0 ? '+' : '−'
  const mag = Math.abs(us)
  if (mag >= 1000) {
    return `${sign}${(mag / 1000).toFixed(3)} ms`
  }
  return `${sign}${Math.round(mag)} µs`
}

function listenForTime(
  comPath: string,
  timeoutMs: number
): { promise: Promise<PcTimeAck>; cancel: (reason: string) => void } {
  let settled = false
  let unsub: () => void = () => {}
  let timer = 0
  let finish: (ack: PcTimeAck) => void = () => {}

  const promise = new Promise<PcTimeAck>((resolve) => {
    finish = (ack) => {
      if (settled) {
        return
      }
      settled = true
      window.clearTimeout(timer)
      unsub()
      resolve(ack)
    }
    unsub = window.lapTimer.serial.onLine((evt) => {
      if (String(evt.comPath ?? '') !== comPath) {
        return
      }
      const name = typeof evt.evt === 'string' ? evt.evt : ''
      if (name === 'time') {
        finish({
          ok: true,
          wall: typeof evt.wall === 'string' ? evt.wall : undefined,
          tsUs: typeof evt.ts_us === 'string' ? evt.ts_us : undefined
        })
        return
      }
      if (name === 'clock_set_fail' || name === 'time_error') {
        const msg = typeof evt.msg === 'string' && evt.msg.length > 0 ? evt.msg : name
        finish({ ok: false, reason: msg })
      }
    })
    timer = window.setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs)
  })

  return {
    promise,
    cancel: (reason) => finish({ ok: false, reason })
  }
}

/** Subscribe first, then write one line. Resolves on evt:time, clock_set_fail, or timeout. */
export async function exchangeTimeCommand(
  comPath: string,
  cmd: string,
  timeoutMs = 1500
): Promise<PcTimeAck> {
  const wait = listenForTime(comPath, timeoutMs)
  const res = await window.lapTimer.serial.writeLine(comPath, cmd)
  if (!res.ok) {
    wait.cancel(res.error ?? 'write failed')
  }
  return wait.promise
}
