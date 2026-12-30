import {
  acceptGateEdge,
  applySkidpadGate,
  createIdleLive,
  createSkidpadSession,
  EMPTY_TIMES,
  f1TimeTones,
  formatGateWall,
  formatSsUuu,
  gateEdgeMatchesSlave,
  gateEdgeTagKey,
  parseTsUsToEpochUs,
  reassignSkidpadTag,
  resetSkidpadLive,
  tagForTrigger
} from '../src/lib/skidpadRun'

function feed(session = createSkidpadSession(), gaps = [0, 5120, 5080, 5200, 5150], stepMs = 2000) {
  const t0 = 1_000_000_000_000n
  let cursor = 0n
  let now = 10_000
  let current = session
  for (let i = 0; i < gaps.length; i++) {
    cursor += BigInt(gaps[i]) * 1000n
    now += stepMs
    current = applySkidpadGate(current, t0 + cursor, now, `k${i}`)
  }
  return current
}

let s = { ...createIdleLive(), phase: 'armed' as const }
const t0 = 1_000_000_000_000n
const gaps = [0n, 5_120_000n, 5_080_000n, 5_200_000n, 5_150_000n]
let now = 10_000
for (let i = 0; i < 5; i++) {
  const edge = t0 + gaps.slice(0, i + 1).reduce((a, b) => a + b, 0n)
  now += 2000
  const r = acceptGateEdge(s, edge, now)
  if (!r.ok) {
    throw new Error(`reject ${r.reason} at ${i + 1}`)
  }
  s = r.state
  if (tagForTrigger(s.triggerCount) !== (['start', 'R1', 'R2', 'L1', 'L2'] as const)[i]) {
    throw new Error(`tag ${i + 1}`)
  }
}
const t = s.times
if (t.right1Ms !== 5120) throw new Error(`R1 ${t.right1Ms}`)
if (t.right2Ms !== 5080) throw new Error(`R2 ${t.right2Ms}`)
if (t.avgRightMs !== 5100) throw new Error(`AvgR ${t.avgRightMs}`)
if (t.left1Ms !== 5200) throw new Error(`L1 ${t.left1Ms}`)
if (t.left2Ms !== 5150) throw new Error(`L2 ${t.left2Ms}`)
if (t.avgLeftMs !== 5175) throw new Error(`AvgL ${t.avgLeftMs}`)
if (s.phase !== 'finished') throw new Error(`phase ${s.phase}`)

const short = acceptGateEdge(createSkidpadSession().live, t0, 20_000)
if (!short.ok) throw new Error('auto-start rejected')
const short2 = acceptGateEdge(short.state, t0 + 400_000n, 20_400, 100)
if (!short2.ok) throw new Error('short lap rejected')
if (short2.state.times.right1Ms !== 400) throw new Error(`short R1 ${short2.state.times.right1Ms}`)

const debounced = acceptGateEdge(short.state, t0 + 50_000n, 20_050)
if (debounced.ok) throw new Error('debounce should reject')

const insideDefault = acceptGateEdge(short.state, t0 + 400_000n, 20_400)
if (insideDefault.ok) throw new Error('400 ms gap must stay inside the 500 ms default')
const equalDefault = acceptGateEdge(short.state, t0 + 500_000n, 20_500)
if (equalDefault.ok) throw new Error('equal gap must not tag')
const aboveDefault = acceptGateEdge(short.state, t0 + 501_000n, 20_501)
if (!aboveDefault.ok || aboveDefault.state.times.right1Ms !== 501) {
  throw new Error('501 ms gap should tag')
}

const done = feed()
if (done.history.length !== 1 || done.history[0].id !== 1) throw new Error('history run 1')
if (done.tags.k0?.tag !== 'start' || done.tags.k4?.tag !== 'L2') throw new Error('tags')
if (done.tags.k0?.runId !== 1 || done.tags.k4?.runId !== 1) throw new Error('run id')
const next = applySkidpadGate(done, t0 + 30_000_000n, 40_000, 'k5')
if (next.live.triggerCount !== 1 || next.tags.k5?.tag !== 'start') throw new Error('post-finish')
if (next.history[0]?.id !== 2) throw new Error('next run id')
if (next.history[1]?.left2Ms !== 5150) throw new Error('finished row kept')

const partial = feed(createSkidpadSession(), [0, 5120])
const reset = resetSkidpadLive(partial)
if (reset.history.length !== 1 || reset.history[0].right1Ms !== 5120) throw new Error('reset kept history')
if (reset.tags.k0?.tag !== 'start' || reset.tags.k1?.tag !== 'R1') throw new Error('reset kept tags')
if (reset.live.phase !== 'armed' || reset.live.triggerCount !== 0) throw new Error('reset live')
const again = applySkidpadGate(reset, t0 + 9_000_000n, 50_000, 'k9')
if (again.tags.k9?.tag !== 'start' || again.tags.k9?.runId !== 2) throw new Error('reset then start')
if (again.history.length !== 2) throw new Error('reset did not keep the partial row')

function stampAt(extraMs: number): string {
  const sec = Math.floor(extraMs / 1000)
  const ms = extraMs % 1000
  return `2026-12-06 12:00:${String(sec).padStart(2, '0')}.${String(ms).padStart(3, '0')}000`
}

let tagged = createSkidpadSession()
let taggedNow = 10_000
for (const extraMs of [0, 5120, 10200]) {
  const stamp = stampAt(extraMs)
  const us = parseTsUsToEpochUs(stamp)
  if (us == null) throw new Error(`stamp ${stamp}`)
  taggedNow += 2000
  tagged = applySkidpadGate(tagged, us, taggedNow, gateEdgeTagKey(stamp))
}
if (tagged.history[0]?.right1Ms !== 5120 || tagged.history[0]?.right2Ms !== 5080) {
  throw new Error(`before reassign ${tagged.history[0]?.right1Ms} ${tagged.history[0]?.right2Ms}`)
}
const r2Key = gateEdgeTagKey(stampAt(10200))
const r1Key = gateEdgeTagKey(stampAt(5120))
const moved = reassignSkidpadTag(tagged, r2Key, 'R1', null)
if (moved.tags[r1Key]) throw new Error('old R1 should lose the tag')
if (moved.tags[r2Key]?.tag !== 'R1') throw new Error('R2 edge should become R1')
if (moved.history[0]?.right1Ms !== 10200 || moved.history[0]?.right2Ms != null) {
  throw new Error(`rebuilt ${moved.history[0]?.right1Ms} ${moved.history[0]?.right2Ms}`)
}
if (moved.live.times.right1Ms !== 10200) throw new Error('live times not rebuilt')

let crossed = createSkidpadSession()
let crossedNow = 10_000
for (const extraMs of [0, 5120, 10200, 15400, 20550, 30550]) {
  const stamp = stampAt(extraMs)
  const us = parseTsUsToEpochUs(stamp)
  if (us == null) throw new Error(`stamp ${stamp}`)
  crossedNow += 2000
  crossed = applySkidpadGate(crossed, us, crossedNow, gateEdgeTagKey(stamp))
}
const oldL2 = gateEdgeTagKey(stampAt(20550))
const newL2 = gateEdgeTagKey(stampAt(30550))
if (crossed.tags[oldL2]?.tag !== 'L2' || crossed.tags[newL2]?.tag !== 'start') {
  throw new Error('cross setup')
}
const replaced = reassignSkidpadTag(crossed, newL2, 'L2', null)
if (replaced.tags[oldL2]) throw new Error('original L2 should be cleared')
if (replaced.tags[newL2]?.tag !== 'L2' || replaced.tags[newL2]?.runId !== 1) {
  throw new Error('new edge should be run 1 L2')
}
const keptRun2 = replaced.history.find((row) => row.id === 2)
if (!keptRun2) throw new Error('run 2 should stay in history')
if (keptRun2.left2Ms != null || keptRun2.right1Ms != null) throw new Error('empty run keeps blank splits')
if (replaced.history.find((row) => row.id === 1)?.left2Ms !== 15150) throw new Error(`left2 ${replaced.history[0]?.left2Ms}`)
if (replaced.live.times.left2Ms !== 15150) throw new Error('live left2 not rebuilt')
if (replaced.live.phase !== 'finished' || replaced.live.lapStartedAtMs != null) {
  throw new Error(`clock still running ${replaced.live.phase}`)
}
const cleared = reassignSkidpadTag(replaced, newL2, null, null)
if (cleared.tags[newL2]) throw new Error('none should clear the chip')
const restored = reassignSkidpadTag(replaced, oldL2, 'L2', 1)
if (restored.tags[oldL2]?.tag !== 'L2' || restored.tags[oldL2]?.runId !== 1) {
  throw new Error('earlier edge should be L2 again')
}
if (restored.tags[newL2]?.tag !== 'start' || restored.tags[newL2]?.runId !== 2) {
  throw new Error('later edge should be start of run 2')
}
if (restored.history.find((row) => row.id === 1)?.left2Ms !== 5150) {
  throw new Error('run 1 left2 should use the restored L2')
}

let lap = createSkidpadSession()
let lapNow = 10_000
for (const extraMs of [0, 3000, 5500]) {
  const stamp = stampAt(extraMs)
  const us = parseTsUsToEpochUs(stamp)
  if (us == null) throw new Error(`stamp ${stamp}`)
  lapNow += 2000
  lap = applySkidpadGate(lap, us, lapNow, gateEdgeTagKey(stamp))
}
if (lap.live.phase !== 'lap3' || lap.live.triggerCount !== 3) throw new Error('expected lap3 before retag')
const retagR1 = reassignSkidpadTag(lap, gateEdgeTagKey(stampAt(5500)), 'R1', null)
if (retagR1.tags[gateEdgeTagKey(stampAt(3000))]) throw new Error('old R1 should be cleared')
if (retagR1.live.phase !== 'lap2' || retagR1.live.triggerCount !== 2) {
  throw new Error(`next tag phase ${retagR1.live.phase} ${retagR1.live.triggerCount}`)
}
if (retagR1.history[0]?.right1Ms !== 5500 || retagR1.history[0]?.right2Ms != null) {
  throw new Error(`right times ${retagR1.history[0]?.right1Ms} ${retagR1.history[0]?.right2Ms}`)
}
const after = applySkidpadGate(retagR1, parseTsUsToEpochUs(stampAt(8000))!, lapNow + 3000, gateEdgeTagKey(stampAt(8000)))
if (after.tags[gateEdgeTagKey(stampAt(8000))]?.tag !== 'R2') throw new Error('next tag should be R2')

const wall = formatGateWall('2026-12-03 18:20:15.213456')
if (!wall || wall.date !== '2026-12-03' || wall.hm !== '18:20' || wall.ssMmm !== '15.213') {
  throw new Error(`wall ${JSON.stringify(wall)}`)
}

const toneRows = [
  { id: 3, animKey: 0, ...EMPTY_TIMES, right1Ms: 4800 },
  { id: 2, animKey: 0, ...EMPTY_TIMES, right1Ms: 5200 },
  { id: 1, animKey: 0, ...EMPTY_TIMES, right1Ms: 5000 }
]
const tones = f1TimeTones(toneRows)
if (tones.get(1)?.right1Ms !== 'green') throw new Error('first record should turn green')
if (tones.get(2)?.right1Ms !== 'yellow') throw new Error('slower time should be yellow')
if (tones.get(3)?.right1Ms !== 'purple') throw new Error('new best should be purple')
if (tones.get(3)?.left1Ms != null) throw new Error('empty split should stay uncolored')

if (formatSsUuu(65_123) !== '65.123') throw new Error(`65 s ${formatSsUuu(65_123)}`)
if (formatSsUuu(105_250) !== '99.999') throw new Error(`cap ${formatSsUuu(105_250)}`)

// An offline slave can keep an address the master has since given to another slave.
const sharedAddr = 637534209
const edgeFromB = { dev_eui: '692952184C2071D7', dev_addr: sharedAddr }
if (gateEdgeMatchesSlave(edgeFromB, { devEui: '692952180C3C69D7', devAddr: sharedAddr })) {
  throw new Error('a shared address must not match another EUI')
}
if (!gateEdgeMatchesSlave(edgeFromB, { uid64: '692952184c2071d7', devAddr: 1 })) throw new Error('same EUI should match')
if (!gateEdgeMatchesSlave({ dev_addr: sharedAddr }, { devEui: '692952180C3C69D7', devAddr: sharedAddr })) {
  throw new Error('address should match when the edge has no EUI')
}

console.log('OK', formatSsUuu(t.avgRightMs), formatSsUuu(t.avgLeftMs))
