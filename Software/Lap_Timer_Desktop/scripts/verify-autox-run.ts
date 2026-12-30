import {
  applyAutoxGate,
  autoxGateFraction,
  autoxGatesAssigned,
  canAddAutoxNode,
  createAutoxSession,
  formatAutoxTime,
  normalizeAutoxSettings,
  previewAutoxInsert,
  startAutoxSession
} from '../src/lib/autoxRun'

function assert(cond: unknown, message: string): void {
  if (!cond) {
    throw new Error(message)
  }
}

assert(autoxGateFraction(0, 0) === 0, 'default lap has only start/finish')
assert(autoxGateFraction(1, 1) === 0.5, 'one node sits opposite start/finish')
assert(Math.abs(autoxGateFraction(1, 2) - 1 / 3) < 1e-12, 'two nodes make three equal sections')
assert(Math.abs(autoxGateFraction(2, 2) - 2 / 3) < 1e-12, 'second node is two thirds around')
assert(previewAutoxInsert(0, 0.2).insertAt === 1, 'first node splits the single lap')
assert(previewAutoxInsert(1, 0.25).insertAt === 1, 'hover left of node 1 inserts before it')
assert(previewAutoxInsert(1, 0.75).insertAt === 2, 'hover right of node 1 inserts after it')
assert(canAddAutoxNode(0) === true, 'editing can add the first node before another slave is ready')
assert(canAddAutoxNode(6) === true, 'seven nodes are still under the cap')
assert(canAddAutoxNode(7) === false, 'node count caps at 7')
assert(
  autoxGatesAssigned(normalizeAutoxSettings({ nodeCount: 0, gates: [{ deviceCode: null, devEui: null }] })) === false,
  'an empty start/finish is not assigned'
)
assert(
  autoxGatesAssigned(
    normalizeAutoxSettings({
      nodeCount: 1,
      gates: [
        { deviceCode: 'aaaaaaaa', devEui: null },
        { deviceCode: 'bbbbbbbb', devEui: null }
      ]
    })
  ) === true,
  'a saved course with one slave per gate is assigned'
)

const t0 = 1_000_000_000_000n
let session = startAutoxSession(createAutoxSession(1))

session = applyAutoxGate(session, 0, t0, 1000, 'sf0', 500)
assert(session.live.openRunId === 1, 'start opens run 1')
assert(session.live.expectedGate === 1, 'next gate is node 1')

session = applyAutoxGate(session, 0, t0 + 400_000n, 1400, 'bounce', 500)
assert(session.tags.bounce == null, 'debounce drops a hit inside 500 ms')

session = applyAutoxGate(session, 0, t0 + 2_000_000n, 3000, 'early-sf', 500)
assert(session.history.length === 0, 'early start/finish does not close the lap')
assert(session.live.expectedGate === 1, 'early start/finish leaves the expected node')

session = applyAutoxGate(session, 1, t0 + 20_000_000n, 21000, 'n1', 500)
assert(session.live.sections[0] === 20000, 'section 1 is node minus start')
assert(session.live.expectedGate === 0, 'after the last node the next gate is start/finish')

session = applyAutoxGate(session, 0, t0 + 41_000_000n, 42000, 'sf1', 500)
assert(session.history.length === 1, 'finish closes the lap')
assert(session.history[0]?.sections[1] === 21000, 'section 2 returns to start/finish')
assert(session.history[0]?.totalMs === 41000, 'total is the sum of sections')
assert(session.live.openRunId === 2, 'the same finish hit starts the next lap')
assert(session.tags.sf1?.runId === 2 && session.tags.sf1.gateIndex === 0, 'finish hit is tagged S/F of the next lap')

const idle = createAutoxSession(0)
const ignored = applyAutoxGate(idle, 0, t0, 1000, 'before-done', 500)
assert(ignored.tags['before-done'] == null, 'hits before Done are not timed')

assert(formatAutoxTime(59_999) === '59.999', 'below a minute stays SS.mmm')
assert(formatAutoxTime(60_000) === '1:00.000', 'a minute shows M:SS.mmm')
assert(formatAutoxTime(65_123.4) === '1:05.123', 'past a minute keeps the seconds padded')
assert(formatAutoxTime(105_250) === '1:45.250', 'past 100 s is not capped')
assert(formatAutoxTime(59_999.6) === '1:00.000', 'rounding up reaches the minute format')
assert(formatAutoxTime(null) === '00.000', 'no time')

console.log('verify-autox-run ok')
