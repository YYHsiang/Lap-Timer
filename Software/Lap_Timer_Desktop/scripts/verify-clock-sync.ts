/** Sync status of each photoeye: USB sync, LoRa sync, a new master clock, and restarts. */
import {
  createSyncClock,
  isMasterClockSet,
  isSyncChecked,
  noteClockEvent,
  noteSyncCheck,
  photoeyeSync,
  syncStatusText,
  type SyncClock
} from '../src/lib/clockSync'

function equal(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`)
  }
}

const MASTER = 'aaaa0001'
const EYE_A = '1111aaaa'
const EYE_B = '2222bbbb'
const DEVICES = [
  { deviceCode: MASTER, role: 'master' },
  { deviceCode: EYE_A, role: 'slave', devAddr: 11, devEui: `00000000${EYE_A}` },
  { deviceCode: EYE_B, role: 'slave', devAddr: 22, devEui: `00000000${EYE_B}` }
]
const NOW = new Date(2026, 11, 27, 12, 0, 0).getTime()

function ts(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}
const BOOT = new Date(2026, 0, 1).getTime()

function feed(state: SyncClock, evt: Record<string, unknown>, atMs = NOW): SyncClock {
  return noteClockEvent(state, evt, DEVICES, MASTER, atMs)
}
const stateOf = (state: SyncClock, code: string) => photoeyeSync(state, code).state

let s = createSyncClock()
equal(stateOf(s, EYE_A), 'unconfirmed', 'nothing seen yet')
equal(isMasterClockSet(s), false, 'master clock unknown at the start')

// A master already on PC time does not ask for a new set.
s = feed(s, { evt: 'device', device_code: MASTER, ts: ts(NOW + 300) })
equal(isMasterClockSet(s), true, 'master time close to the PC counts as set')
equal(isMasterClockSet(feed(createSyncClock(), { evt: 'device', device_code: MASTER, ts: ts(BOOT + 9000) })), false, 'boot time does not')

// USB sync
s = feed(s, { evt: 'device', device_code: EYE_A, ts: ts(BOOT + 5000) })
s = feed(s, { evt: 'sync_commit', device_code: EYE_A, ts: ts(NOW) })
equal(stateOf(s, EYE_A), 'synced', 'sync_commit marks its own photoeye')
equal(stateOf(s, EYE_B), 'unconfirmed', 'and no other')
equal(syncStatusText(photoeyeSync(s, EYE_A), NOW + 12 * 60_000), 'Synced 12 min ago', 'status text')

// LoRa sync
s = feed(s, { evt: 'sync_ack', device_code: MASTER, dev_addr: 22, ts: ts(NOW + 1000) })
equal(stateOf(s, EYE_B), 'synced', 'sync_ack is matched by dev_addr')
equal(isSyncChecked(s), false, 'not checked yet')
s = noteSyncCheck(s)
equal(isSyncChecked(s), true, 'a finished pulse counts as the check')

// A corrected backward step is not a restart
equal(
  stateOf(feed(s, { evt: 'sync_commit', device_code: EYE_A, ts: ts(NOW - 60_000) }), EYE_A),
  'synced',
  'a sync that moves the clock back is not a restart'
)

// Master clock set again
const reset = feed(s, { evt: 'clock_set_ok', device_code: MASTER, ts: ts(NOW + 2000) })
equal(stateOf(reset, EYE_A), 'needs', 'a new master clock ends every sync')
equal(stateOf(reset, EYE_B), 'needs', 'a new master clock ends every sync')
equal(isSyncChecked(reset), false, 'and the check')
equal(stateOf(feed(reset, { evt: 'sync_commit', device_code: EYE_A, ts: ts(NOW + 3000) }), EYE_A), 'synced', 'syncing again clears it')

// Photoeye restart on USB
const eyeRestart = feed(s, { evt: 'boot', device_code: EYE_A, ts: ts(BOOT + 100) })
equal(stateOf(eyeRestart, EYE_A), 'needs', 'time jumping back is a restart')
equal(stateOf(eyeRestart, EYE_B), 'synced', 'the other photoeye keeps its sync')
equal(stateOf(feed(s, { evt: 'x', device_code: EYE_A, ts: ts(NOW - 200) }), EYE_A), 'synced', 'a small step back is not a restart')
equal(stateOf(feed(s, { evt: 'x', device_code: EYE_A, ts: 'invalid' }), EYE_A), 'synced', 'an invalid time is ignored')

// Master restart
const masterRestart = feed(s, { evt: 'boot', device_code: MASTER, ts: ts(BOOT + 100) })
equal(stateOf(masterRestart, EYE_A), 'needs', 'a master restart ends every sync')
equal(isMasterClockSet(masterRestart), false, 'and the master clock must be set again')

// Photoeye restart seen only over LoRa
const gate = (edgeMs: number) => ({
  evt: 'gate_edge',
  device_code: MASTER,
  dev_eui: `00000000${EYE_B}`,
  dev_addr: 22,
  ts: ts(NOW + 5000),
  ts_us: `${ts(edgeMs)}000`
})
equal(stateOf(feed(s, gate(NOW + 4900)), EYE_B), 'synced', 'a normal gate edge keeps the sync')
const far = feed(s, gate(BOOT + 60_000))
equal(stateOf(far, EYE_B), 'needs', 'a gate edge far from the master time ends the sync')
equal(stateOf(far, EYE_A), 'synced', 'only for the photoeye that sent it')

console.log('verify-clock-sync ok')
