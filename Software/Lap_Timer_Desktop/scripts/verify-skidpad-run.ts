import { acceptGateEdge, createIdleLive, formatSsUuu } from '../src/lib/skidpadRun'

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
}
const t = s.times
if (t.right1Ms !== 5120) throw new Error(`R1 ${t.right1Ms}`)
if (t.right2Ms !== 5080) throw new Error(`R2 ${t.right2Ms}`)
if (t.avgRightMs !== 5100) throw new Error(`AvgR ${t.avgRightMs}`)
if (t.left1Ms !== 5200) throw new Error(`L1 ${t.left1Ms}`)
if (t.left2Ms !== 5150) throw new Error(`L2 ${t.left2Ms}`)
if (t.avgLeftMs !== 5175) throw new Error(`AvgL ${t.avgLeftMs}`)
if (s.phase !== 'finished') throw new Error(`phase ${s.phase}`)
console.log('OK', formatSsUuu(t.avgRightMs), formatSsUuu(t.avgLeftMs))
