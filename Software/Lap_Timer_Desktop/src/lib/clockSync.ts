/** Whether each photoeye still shares the master's clock. Built only from events seen since the app opened. */

import { gateEdgeMatchesSlave } from './skidpadRun'

type Evt = Record<string, unknown>

/** A board's time going back by more than this means it restarted. Restarted boards begin at 2026-01-01. */
const RESTART_JUMP_MS = 5000
/** A gate edge this far from the master's time cannot come from a synced photoeye. */
const GATE_CLOCK_LIMIT_MS = 60_000
/** The master counts as set when it is this close to the PC, so reopening the app does not ask for a new set. */
const MASTER_PC_LIMIT_MS = 5000

/** These events move the clock on purpose. The first line after the move is the new baseline. */
const CLOCK_MOVES = new Set(['clock_set_ok', 'sync_commit', 'sync_drift_applied'])

export type NeedsSyncReason = 'clock_set' | 'master_restart' | 'restart' | 'clock_off'

export type SyncClock = {
  seq: number
  /** Last `ts` seen from each board, epoch ms. */
  lastTsMs: Record<string, number>
  masterInvalid: { seq: number; reason: NeedsSyncReason } | null
  masterClockSet: boolean
  /** Master `ts` minus PC time at the last master event. */
  masterPcDeltaMs: number | null
  photoeyes: Record<
    string,
    { syncedSeq?: number; syncedAtMs?: number; invalidSeq?: number; reason?: NeedsSyncReason }
  >
  /** Set when a check pulse finishes. */
  checkSeq: number
}

export type ClockDevice = {
  deviceCode: string
  role?: string
  devEui?: string | null
  uid64?: string | null
  devAddr?: number | null
}

export type PhotoeyeSync =
  | { state: 'synced'; seq: number; syncedAtMs: number }
  | { state: 'needs'; reason: NeedsSyncReason }
  | { state: 'unconfirmed' }

export function createSyncClock(): SyncClock {
  return {
    seq: 0,
    lastTsMs: {},
    masterInvalid: null,
    masterClockSet: false,
    masterPcDeltaMs: null,
    photoeyes: {},
    checkSeq: 0
  }
}

export function noteSyncCheck(state: SyncClock): SyncClock {
  return { ...state, seq: state.seq + 1, checkSeq: state.seq + 1 }
}

/** True when a check pulse finished after the last sync, clock set or restart. */
export function isSyncChecked(state: SyncClock): boolean {
  const changes = Object.values(state.photoeyes).flatMap((p) => [p.syncedSeq ?? 0, p.invalidSeq ?? 0])
  return state.checkSeq > Math.max(0, state.masterInvalid?.seq ?? 0, ...changes)
}

/** `YYYY-MM-DD HH:MM:SS.fff` or `.ffffff`, local time, to epoch ms. */
export function parseBoardTsMs(value: unknown): number | null {
  if (typeof value !== 'string') {
    return null
  }
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})\d*$/.exec(value.trim())
  if (!m) {
    return null
  }
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]).getTime()
}

export function noteClockEvent(
  state: SyncClock,
  evt: Evt,
  devices: ClockDevice[],
  masterDeviceCode: string | null,
  nowMs: number
): SyncClock {
  const name = typeof evt.evt === 'string' ? evt.evt : ''
  const sender = typeof evt.device_code === 'string' ? evt.device_code.toLowerCase() : ''
  if (!name || !sender) {
    return state
  }
  const isMaster = masterDeviceCode != null && sender === masterDeviceCode.toLowerCase()
  const seq = state.seq + 1
  const next: SyncClock = { ...state, seq }

  const invalidate = (code: string, reason: NeedsSyncReason) => {
    next.photoeyes = { ...next.photoeyes, [code]: { ...next.photoeyes[code], invalidSeq: seq, reason } }
  }
  const markSynced = (code: string) => {
    next.photoeyes = { ...next.photoeyes, [code]: { ...next.photoeyes[code], syncedSeq: seq, syncedAtMs: nowMs } }
  }

  const tsMs = parseBoardTsMs(evt.ts)
  if (tsMs != null) {
    const last = state.lastTsMs[sender]
    next.lastTsMs = { ...state.lastTsMs, [sender]: tsMs }
    if (isMaster) {
      next.masterPcDeltaMs = tsMs - nowMs
    }
    if (last != null && tsMs < last - RESTART_JUMP_MS && !CLOCK_MOVES.has(name)) {
      if (isMaster) {
        next.masterInvalid = { seq, reason: 'master_restart' }
        next.masterClockSet = false
      } else {
        invalidate(sender, 'restart')
      }
    }
  }

  // Only a master accepts `time set`.
  if (name === 'clock_set_ok') {
    next.masterInvalid = { seq, reason: 'clock_set' }
    next.masterClockSet = true
  } else if (name === 'sync_commit' && !isMaster) {
    markSynced(sender)
  } else if (name === 'sync_ack' && typeof evt.dev_addr === 'number') {
    const slave = devices.find((d) => d.role === 'slave' && d.devAddr === evt.dev_addr)
    if (slave) {
      const code = slave.deviceCode.toLowerCase()
      markSynced(code)
      if (tsMs != null) {
        // The photoeye now shares the master's time, so a later restart still shows as a jump back.
        next.lastTsMs = { ...next.lastTsMs, [code]: tsMs }
      }
    }
  } else if (name === 'gate_edge' && tsMs != null) {
    const slave = devices.find((d) => d.role === 'slave' && gateEdgeMatchesSlave(evt, d))
    const edgeMs = parseBoardTsMs(evt.ts_us)
    if (slave && edgeMs != null && Math.abs(edgeMs - tsMs) > GATE_CLOCK_LIMIT_MS) {
      invalidate(slave.deviceCode.toLowerCase(), 'clock_off')
    }
  }
  return next
}

export function photoeyeSync(state: SyncClock, deviceCode: string): PhotoeyeSync {
  const own = state.photoeyes[deviceCode.toLowerCase()]
  const masterSeq = state.masterInvalid?.seq ?? 0
  const ownSeq = own?.invalidSeq ?? 0
  const invalidSeq = Math.max(masterSeq, ownSeq)
  if (own?.syncedSeq != null && own.syncedAtMs != null && own.syncedSeq > invalidSeq) {
    return { state: 'synced', seq: own.syncedSeq, syncedAtMs: own.syncedAtMs }
  }
  if (invalidSeq > 0) {
    const reason = ownSeq > masterSeq ? own?.reason : state.masterInvalid?.reason
    return { state: 'needs', reason: reason ?? 'restart' }
  }
  return { state: 'unconfirmed' }
}

export function isMasterClockSet(state: SyncClock): boolean {
  return (
    state.masterClockSet ||
    (state.masterPcDeltaMs != null && Math.abs(state.masterPcDeltaMs) < MASTER_PC_LIMIT_MS)
  )
}

export function needsSyncText(reason: NeedsSyncReason): string {
  switch (reason) {
    case 'clock_set':
      return 'The master clock was set after the last sync.'
    case 'master_restart':
      return 'The master restarted.'
    case 'restart':
      return 'This photoeye restarted.'
    case 'clock_off':
      return 'Its last gate edge was more than 60 s from the master time.'
  }
}

export function syncStatusText(sync: PhotoeyeSync, nowMs: number): string {
  if (sync.state === 'needs') {
    return 'Needs sync'
  }
  if (sync.state === 'unconfirmed') {
    return 'Not confirmed'
  }
  const minutes = Math.floor(Math.max(0, nowMs - sync.syncedAtMs) / 60_000)
  if (minutes < 1) {
    return 'Synced just now'
  }
  if (minutes < 60) {
    return `Synced ${minutes} min ago`
  }
  return `Synced ${Math.floor(minutes / 60)} h ago`
}
