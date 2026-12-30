/** Recording mode, saved timer tags, filters and CSV rows, from gate edge to file. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { exportCsv, listSessions, readSession, readTags, sessionPath, writeTags } from '../electron/main/logFiles'
import { normalizeAutoxSettings } from '../src/lib/autoxRun'
import { gateEdgeKeyOf, rawDeviceLabel } from '../src/lib/gateDevice'
import { createCsvRowWriter, CSV_HEADER, EMPTY_LOG_FILTER, type LogFilter } from '../src/lib/logExport'
import { useAppStore } from '../src/store/appStore'

function assert(cond: unknown, message: string): void {
  if (!cond) {
    throw new Error(message)
  }
}

function equal(actual: unknown, expected: unknown, message: string): void {
  assert(actual === expected, `${message}: expected ${String(expected)}, got ${String(actual)}`)
}

const MASTER = 'aaaa0001'
const EYE_A = '1111aaaa'
const EYE_B = '2222bbbb'
const eui = (code: string) => `00000000${code}`

const lines: string[] = []
;(globalThis as unknown as { window: unknown }).window = {
  lapTimer: {
    events: {
      append: async (evt: unknown) => {
        lines.push(JSON.stringify(evt))
        return { ok: true }
      },
      saveTags: async () => ({ ok: true })
    },
    devices: { save: async () => ({ ok: true }) }
  }
}

/** `seconds` after 12:00:00. */
function stamp(seconds: number): string {
  const us = Math.round(seconds * 1e6)
  const s = Math.floor(us / 1e6)
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return `2026-12-27 12:${pad(Math.floor(s / 60))}:${pad(s % 60)}.${pad(us % 1e6, 6)}`
}

function edge(code: string, seconds: number) {
  const tsUs = stamp(seconds)
  return {
    comPath: 'COM3',
    ts: tsUs.slice(0, -3),
    evt: 'gate_edge',
    device_code: MASTER,
    dev_eui: eui(code),
    ts_us: tsUs,
    ts_us_raw: tsUs,
    rssi: -41,
    snr: 9.5
  }
}

const store = useAppStore
const send = (evt: Record<string, unknown>) => store.getState().ingestEvent(evt)
const keyOf = (evt: Record<string, unknown>) => gateEdgeKeyOf(evt) as string

store.getState().upsertDevice({ deviceCode: MASTER, role: 'master', status: 'ready', comPath: 'COM3' })
store.getState().upsertDevice({ deviceCode: EYE_A, role: 'slave', status: 'ready', devEui: eui(EYE_A) })
store.getState().upsertDevice({ deviceCode: EYE_B, role: 'slave', status: 'ready', devEui: eui(EYE_B) })
store.setState({
  skidpadSettings: { startFinishDeviceCode: EYE_A, startFinishDevEui: eui(EYE_A), debounceMs: 500 },
  autoxSettings: normalizeAutoxSettings({
    nodeCount: 1,
    gates: [
      { deviceCode: EYE_A, devEui: null },
      { deviceCode: EYE_B, devEui: null }
    ],
    debounceMs: 500
  })
})
store.getState().setAutoxNodes(1)
store.setState({
  autoxSettings: normalizeAutoxSettings({
    nodeCount: 1,
    gates: [
      { deviceCode: EYE_A, devEui: null },
      { deviceCode: EYE_B, devEui: null }
    ],
    debounceMs: 500
  })
})
store.getState().startAutox()

// Recording mode
const untimed = edge(EYE_A, 1)
send(untimed)
equal(Object.keys(store.getState().logTags).length, 0, 'no edge is timed before a mode is opened')
equal(store.getState().skidpadSession.live.phase, 'armed', 'Skidpad stays ready before it is opened')
equal(store.getState().autoxSession.live.phase, 'armed', 'AutoX stays ready before it is opened')

store.getState().setView('timer')
equal(store.getState().timerPage, 'chooser', 'Timer opens on the chooser')
store.getState().openTimerMode('skidpad')
const skid = [10, 15.1234, 20.2, 25.4, 30.55].map((s) => edge(EYE_A, s))
skid.forEach(send)
equal(store.getState().skidpadSession.history.length, 1, 'Skidpad takes its edges')
equal(store.getState().autoxSession.live.phase, 'armed', 'AutoX takes none of them')

const cleared = edge(EYE_A, 40)
send(cleared)
equal(store.getState().skidpadSession.live.phase, 'lap1', 'the next run is open')
store.getState().openTimerMode('autox')
equal(store.getState().skidpadSession.live.phase, 'armed', 'opening AutoX clears the running Skidpad lap')
equal(store.getState().skidpadSession.history.length, 2, 'Skidpad history stays')

// AutoX: a full lap, then a reset lap that must not be closed by the next start
const lap1 = [edge(EYE_A, 100), edge(EYE_B, 145.5)]
lap1.forEach(send)
store.getState().setView('logs')
const lap2Start = edge(EYE_A, 205.25)
send(lap2Start)
const lap1Row = store.getState().autoxSession.history[0]
equal(lap1Row?.totalMs, 105250, 'AutoX keeps recording on another page')
store.getState().resetAutoxLive()
const lap3 = [edge(EYE_A, 300), edge(EYE_B, 320), edge(EYE_A, 350)]
lap3.forEach(send)

const tags = () => store.getState().logTags
equal(tags()[keyOf(lap3[0])]?.opensOnly, true, 'the first start after a reset closes nothing')
equal(tags()[keyOf(lap3[2])]?.opensOnly, undefined, 'a finishing hit does close its lap')

function rowsFor(filter: Partial<LogFilter> = {}, events = lines): Record<string, string>[] {
  const toRow = createCsvRowWriter(tags(), { ...EMPTY_LOG_FILTER, ...filter })
  return events.flatMap((line) => {
    const row = toRow(line)
    return row == null ? [] : [parseRow(row)]
  })
}

/** Reads one CSV line back, with quotes, to prove the quoting. */
function parseRow(row: string): Record<string, string> {
  const cells: string[] = []
  let at = 0
  while (at <= row.length) {
    if (row[at] === '"') {
      let end = at + 1
      while (row[end] !== '"' || row[end + 1] === '"') {
        end += row[end] === '"' ? 2 : 1
      }
      cells.push(row.slice(at + 1, end).replace(/""/g, '"'))
      at = end + 2
    } else {
      const end = row.indexOf(',', at)
      cells.push(row.slice(at, end < 0 ? undefined : end))
      at = end < 0 ? row.length + 1 : end + 1
    }
  }
  const names = CSV_HEADER.split(',')
  equal(cells.length, names.length, 'every row has every column')
  return Object.fromEntries(names.map((name, i) => [name, cells[i]]))
}

const rowOf = (rows: Record<string, string>[], evt: { ts_us: string }) => {
  const row = rows.find((item) => item.ts_us === evt.ts_us)
  assert(row, `row for ${evt.ts_us}`)
  return row as Record<string, string>
}

let rows = rowsFor()
equal(rows.length, lines.length, 'one row per event')
equal(rows[0].raw_json, lines[0], 'raw_json is the original line')
equal(rows[0].photoeye, EYE_A.toUpperCase(), 'photoeye comes from dev_eui')
equal(rows[0].device_code, MASTER, 'device_code stays the sender')

const blank = rowOf(rows, untimed)
equal(blank.timer_mode + blank.lap + blank.tag + blank.split_s, '', 'an untimed edge has blank timer columns')

const r2 = rowOf(rows, skid[2])
equal(`${r2.timer_mode} ${r2.lap} ${r2.tag} ${r2.split} ${r2.split_s}`, 'skidpad 1 R2 R2 5.076', 'Skidpad R2')
const skidRow = store.getState().skidpadSession.history.at(-1)
equal(rowOf(rows, skid[1]).split_s, ((skidRow?.right1Ms ?? 0) / 1000).toFixed(3), 'R1 equals Time History')
equal(r2.side_avg_s, ((skidRow?.avgRightMs ?? 0) / 1000).toFixed(3), 'right average equals Time History')
equal(rowOf(rows, skid[4]).side_avg_s, ((skidRow?.avgLeftMs ?? 0) / 1000).toFixed(3), 'left average equals Time History')
equal(rowOf(rows, skid[4]).closed_lap, '', 'Skidpad has no closed lap column')

const node = rowOf(rows, lap1[1])
equal(`${node.lap} ${node.tag} ${node.split} ${node.split_s}`, '1 1 S1 45.500', 'AutoX node')
const finish = rowOf(rows, lap2Start)
equal(
  `${finish.lap} ${finish.tag} ${finish.split} ${finish.split_s} ${finish.closed_lap} ${finish.lap_total_s}`,
  '2 S/F S2 59.750 1 105.250',
  'a finishing hit starts lap 2 and describes lap 1'
)
const fresh = rowOf(rows, lap3[0])
equal(`${fresh.lap} [${fresh.closed_lap}] [${fresh.lap_total_s}]`, '3 [] []', 'a reset lap is not closed by the next start')
equal(rowOf(rows, lap3[2]).lap_total_s, '50.000', 'the lap after a reset is complete')

// Missing split
store.getState().reassignAutoxTag(keyOf(lap1[1]), null, null)
rows = rowsFor()
equal(rowOf(rows, lap1[1]).timer_mode, '', 'a cleared tag has blank timer columns')
equal(rowOf(rows, lap2Start).split_s, '', 'a split with a missing gate is blank')
equal(rowOf(rows, lap2Start).lap_total_s, '105.250', 'the lap total still comes from start/finish')
equal(
  store.getState().autoxSession.history.find((row) => row.id === 2)?.totalMs ?? null,
  null,
  'a retag does not finish the reset lap'
)

// Retag into the other mode
store.getState().reassignSkidpadTag(keyOf(lap1[1]), 'R1', 2)
equal(tags()[keyOf(lap1[1])]?.mode, 'skidpad', 'the edge now belongs to Skidpad')
store.getState().reassignAutoxTag(keyOf(lap1[1]), 1, 1)
equal(tags()[keyOf(lap1[1])]?.mode, 'autox', 'tagging in AutoX takes it back')
equal(store.getState().skidpadSession.tags[keyOf(lap1[1])], undefined, 'and clears it in Skidpad')
equal(rowOf(rowsFor(), lap1[1]).split_s, '45.500', 'the split returns after the retag')

// A course edit leaves recorded laps alone
const before = JSON.stringify(tags())
store.getState().editAutoxCourse()
store.getState().removeAutoxNodeAt(1)
equal(JSON.stringify(tags()), before, 'a course edit does not change saved tags')

// Filters
send({ comPath: 'COM3', ts: stamp(400).slice(0, -3), evt: 'link_probe_ul', device_code: MASTER, dev_eui: eui(EYE_B), rssi: -50 })
send({ ts: stamp(401).slice(0, -3), evt: 'error', device_code: MASTER, msg: 'say "hi", then\nstop' })
equal(rowsFor({ gateOnly: true }).length, lines.length - 2, 'gate edges only')
// Five edges of run 1 and the start of run 2, less the R1 that the retag above moved away.
equal(rowsFor({ mode: 'skidpad' }).length, 5, 'timer filter')
equal(rowsFor({ device: EYE_B.toUpperCase() }).length, 3, 'device filter matches the photoeye')
equal(rowsFor({ text: 'SAY \\"HI' }).length, 1, 'text search ignores case')
equal(rowsFor({ evt: 'error' })[0].raw_json, lines.at(-1), 'quotes and line breaks survive the CSV')

// The same uplink written twice
const twice = rowsFor({}, [...lines, JSON.stringify(lap2Start)])
equal(twice.filter((row) => row.lap_total_s === '105.250').length, 1, 'a repeated line does not repeat the lap')

// Files
async function files(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lap-timer-'))
  try {
    const name = '2026-12-27_120000.ndjson'
    const log = join(dir, name)
    const text = `${lines.join('\n')}\n{"evt":"gate_ed`
    writeFileSync(log, text)
    writeFileSync(join(dir, '2026-12-26_120000.ndjson'), '')
    writeTags(log, tags())
    equal(JSON.stringify(readTags(log)), JSON.stringify(tags()), 'tags survive a save')
    equal(listSessions(dir).map((item) => item.name).join(), name, 'empty logs and tag files are not listed')
    const session = await readSession(log)
    equal(session.events.length, lines.length, 'a cut line is skipped on screen')
    equal(session.total, lines.length, 'and not counted')

    const out = join(dir, 'out.csv')
    equal(await exportCsv(log, out, EMPTY_LOG_FILTER, readTags(log)), lines.length + 1, 'and kept in the CSV')
    assert(readFileSync(out, 'utf8').startsWith(`${CSV_HEADER}\r\n`), 'the CSV has a header')
    equal(readFileSync(log, 'utf8'), text, 'the log file is unchanged')

    const old = join(dir, '2026-12-25_120000.ndjson')
    writeFileSync(old, `${lines[0]}\n`)
    equal(Object.keys(readTags(old)).length, 0, 'an older log has no tags')
    equal(await exportCsv(old, out, EMPTY_LOG_FILTER, readTags(old)), 1, 'an older log still exports')

    for (const bad of ['../devices.json', '2026-12-27_120000.tags.json', 'a/2026-12-27_120000.ndjson']) {
      let threw = false
      try {
        sessionPath(dir, bad)
      } catch {
        threw = true
      }
      assert(threw, `${bad} is refused`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

equal(rawDeviceLabel(untimed, store.getState().devices), EYE_A.toUpperCase(), 'raw data names the photoeye')

void files().then(
  () => console.log('verify-log-export ok'),
  (err) => {
    console.error(err)
    process.exitCode = 1
  }
)
