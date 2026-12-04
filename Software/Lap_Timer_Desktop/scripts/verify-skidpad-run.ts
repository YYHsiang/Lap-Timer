import {
  acceptGateEdge,
  applySkidpadGate,
  createIdleLive,
  createSkidpadSession,
  formatGateWall,
  formatSsUuu,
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
const short2 = acceptGateEdge(short.state, t0 + 400_000n, 20_400)
if (!short2.ok) throw new Error('short lap rejected')
if (short2.state.times.right1Ms !== 400) throw new Error(`short R1 ${short2.state.times.right1Ms}`)

const debounced = acceptGateEdge(short.state, t0 + 50_000n, 20_050)
if (debounced.ok) throw new Error('debounce should reject')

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

const wall = formatGateWall('2026-12-03 18:20:15.213456')
if (!wall || wall.date !== '2026-12-03' || wall.hm !== '18:20' || wall.ssMmm !== '15.213') {
  throw new Error(`wall ${JSON.stringify(wall)}`)
}

console.log('OK', formatSsUuu(t.avgRightMs), formatSsUuu(t.avgLeftMs))
