/** Parse LapTimerClock ts_us: YYYY-MM-DD HH:MM:SS.uuuuuu → epoch µs (local). */
export function parseTsUs(s: string): bigint | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{6})$/.exec(s.trim())
  if (!m) {
    return null
  }
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const d = Number(m[3])
  const h = Number(m[4])
  const mi = Number(m[5])
  const sec = Number(m[6])
  const us = Number(m[7])
  const date = new Date(y, mo, d, h, mi, sec)
  return BigInt(date.getTime()) * 1000n + BigInt(us)
}

/** Signed duration as ±0000-00-00 HH:MM:SS.uuuuuu from microsecond delta. */
export function formatDurationUs(deltaUs: bigint): string {
  const sign = deltaUs >= 0n ? '+' : '-'
  let mag = deltaUs >= 0n ? deltaUs : -deltaUs
  const usPart = Number(mag % 1_000_000n)
  let totalSec = mag / 1_000_000n
  const sec = Number(totalSec % 60n)
  totalSec /= 60n
  const min = Number(totalSec % 60n)
  totalSec /= 60n
  const hour = Number(totalSec % 24n)
  const day = Number(totalSec / 24n)
  return `${sign}${String(day).padStart(4, '0')}-00-00 ${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(usPart).padStart(6, '0')}`
}

export function deltaTsUs(slaveTs: string, masterTs: string): string | null {
  const s = parseTsUs(slaveTs)
  const m = parseTsUs(masterTs)
  if (s == null || m == null) {
    return null
  }
  return formatDurationUs(s - m)
}

/** Numeric slave − master delta in µs (for charts / RANSAC). */
export function deltaUsNumber(slaveTs: string, masterTs: string): number | null {
  const s = parseTsUs(slaveTs)
  const m = parseTsUs(masterTs)
  if (s == null || m == null) {
    return null
  }
  const delta = s - m
  const n = Number(delta)
  return Number.isFinite(n) ? n : null
}
