'use strict'

// A long trip whose walks go round asks for its own way on (src/travel/trip-circle.js).
// Real Realm 2026-11-23 14:48:17-14:50:43 JST, the trip back to the mine at (9808, 10178) from 50 m east of it
// (.local/long-travel/legs.jsonl on the PC): 126 passes, one second each, all `via point, moved true`:
//   (9857,68,10165) > (9858,69,10163), 50 m > 52 m left, 63 times
//   (9858,69,10163) > (9857,68,10165), 52 m > 50 m left, 63 times
// No line of the detour (「掘る・積む道」), 「停止: 同じ場所から先へ進めていません」 every twelve passes, the trip
// started again from the same feet each time, and from 14:50:45 the Bot stood there (goal early.home_reserve#4
// held at 15:20:33).
// Real: createLongTravel (the pass loop, the stuck guard, the detour call) and the trip circle.
// Stand-ins: the relay-point search answers as the legs were recorded, the walk moves the feet to the point, the
// chunk leg has no route, and the detour moves the feet nine blocks toward the destination.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLongTravel } = require('../src/travel/long-travel')
const { createTripCircle } = require('../src/travel/trip-circle')

const MINE = { x: 9808, z: 10178 }
const A = { x: 9856.5, y: 68, z: 10164.6 }, B = { x: 9857.6, y: 69, z: 10162.9 }
const column = p => `${Math.floor(p.x)},${Math.floor(p.z)}`
const left = p => Math.hypot(MINE.x - p.x, MINE.z - p.z)
const toward = (p, metres) => { const d = left(p), k = Math.min(1, metres / d); return { x: p.x + (MINE.x - p.x) * k, y: p.y, z: p.z + (MINE.z - p.z) * k } }

// The plateau of 14:48: from A the only relay point is B and from B it is A. Anywhere else the walk leads on.
function plateau ({ detour, back = false } = {}) {
  const state = { phase: 'spawned', health: 19.8, position: { x: A.x, y: A.y + 1.62, z: A.z } }
  const feet = () => ({ x: state.position.x, y: state.position.y - 1.62, z: state.position.z })
  const stand = p => { state.position = { x: p.x, y: p.y + 1.62, z: p.z } }
  const w = { state, feet, logs: [], walks: [], detours: [], chunks: 0 }
  w.travel = createLongTravel({
    getState: () => state, log: text => w.logs.push(text), save: async () => {}, pollMs: 1, stopWhenBlocked: true,
    sleep: () => new Promise(resolve => setImmediate(resolve)),
    chunkTravel: { start: async () => { w.chunks++ }, status: () => ({ busy: false, phase: 'failed', error: { code: 'CHUNK_TRAVEL_NO_ROUTE' } }), cancel: async () => {} },
    findPoint: async at => column(at) === column(A) ? B : column(at) === column(B) ? A : back ? A : toward(at, 10),
    walkTo: async point => { w.walks.push(`${column(feet())}>${column(point)}`); stand(point); return { ok: true } },
    detour: detour === null ? null : async () => { w.detours.push(column(feet())); return detour ? detour(w, stand) : (stand(toward(feet(), 9)), { ok: true, code: 'DETOUR_BUILT' }) }
  })
  w.run = async () => {
    w.travel.start({ destination: MINE })
    const until = Date.now() + 8000
    while (w.travel.status().busy && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 2))
    return w.travel.status()
  }
  return w
}

test('the two columns of 14:48 JST: the third return asks for the detour, and the trip arrives', async () => {
  const w = plateau()
  const ended = await w.run()
  assert.equal(ended.phase, 'arrived', w.logs.slice(-4).join(' / '))
  assert.equal(w.detours.length, 1, 'one detour leaves the plateau')
  const round = w.walks.findIndex((_, i) => w.walks.slice(0, i + 1).filter(leg => leg.endsWith('>' + column(B))).length === 3)
  assert.equal(round, 4, 'A>B, B>A, A>B, B>A, A>B: the fifth walk ends in the same column for the third time')
  assert.equal(w.chunks, 0, 'a walk that went round goes straight to the detour, not to one more walked leg')
  assert.ok(w.logs.some(text => /歩きが同じ場所 \(9857, 10162\) へ 3 回戻りました。歩く道では近づけないため、ほかの道を試します（残り 5\dm）/.test(text)), w.logs.join('\n'))
  assert.equal(w.logs.some(text => /同じ場所から先へ進めていません/.test(text)), false)
})

test('a detour that leaves no way on ends the trip with the reason after a few passes, not after rounds of walking', async () => {
  const w = plateau({ detour: () => ({ ok: false, code: 'NO_BUILD_ROUTE' }) })
  const ended = await w.run()
  assert.equal(ended.phase, 'stopped')
  assert.equal(ended.reason, 'LONG_TRAVEL_NO_PROGRESS')
  // A relay point in a column already gone round is not walked to again (live 2026-12-11 14:26-14:29 JST): after the
  // first round only the walk to the other column is made, then the rounds are passes without a walk.
  assert.equal(w.walks.length, 6, 'five walks to the first round, one more to the column not yet round')
  assert.equal(w.detours.length, 5, 'asked after every round but the last')
})

// Live 2026-12-11 14:26:36-14:29:03 JST, 30 m from the old mine (15358, 11501): after each dig-and-stack step to
// (15364, 80, 11523) the relay walk led back to (15366, 11529), five times in 2.5 min. A relay point in a column where
// walks have already gone round is not walked to; the detour goes on from where it ended, and the trip arrives.
test('a relay point that leads back to a column gone round is not walked to: the detour goes on and the trip arrives', async () => {
  const w = plateau({ back: true })
  const ended = await w.run()
  assert.equal(ended.phase, 'arrived', w.logs.slice(-4).join(' / '))
  assert.ok(w.logs.some(text => /中継点 \(\d+, \d+\) は歩きが何度も戻った場所のため、歩かずにほかの道を試します/.test(text)), w.logs.join('\n'))
})

test('without a detour (a trip outside play) the round is a failed pass like any other', async () => {
  const w = plateau({ detour: null })
  const ended = await w.run()
  assert.equal(ended.phase, 'stopped')
  assert.ok(['LONG_TRAVEL_BLOCKED', 'LONG_TRAVEL_NO_PROGRESS'].includes(ended.reason), ended.reason)
})

// Live 2026-12-31 23:47:41 and 23:49:21 JST: the walk that went round was one proved by the settle witness (relayProof),
// which has no exact packet; the line about it read that missing packet and the trip ended with
// 「Cannot read properties of null (reading 'x')」, 6 m short, twice in two minutes.
test('a round found on a walk proved by the settle witness goes to the detour, not to an exception', async () => {
  const state = { phase: 'spawned', health: 19.8, connectionId: 'c1', startedAt: '2026-12-31T14:47:00.000Z', runtimeEntityId: '1', profile: 'p', dimension: 'overworld', realm: { id: '1' }, lifecycle: { deathId: 0 } }
  let clock = 1000
  const stand = p => { state.position = { x: p.x, y: p.y + 1.62, z: p.z }; state.positionUpdatedAt = ++clock }
  const feet = () => ({ x: state.position.x, y: state.position.y - 1.62, z: state.position.z })
  stand(A)
  const scope = require('../src/movement/server-position-verifier').observedScope(state)
  assert.ok(scope, 'the scene has a scope to prove a relay in')
  const logs = []
  let detours = 0, proved = 0
  // B in the middle of its column: the witness is a volume 0.2 wide.
  const mid = { x: 9856.5 - 2, y: 69, z: 10162.5 }
  const travel = createLongTravel({
    getState: () => state, getConfirmedState: () => state, generation: () => 1, now: () => ++clock, log: text => logs.push(text), save: async () => {}, pollMs: 1, stopWhenBlocked: true,
    sleep: () => new Promise(resolve => setImmediate(resolve)),
    chunkTravel: { start: async () => {}, status: () => ({ busy: false, phase: 'failed', error: { code: 'CHUNK_TRAVEL_NO_ROUTE' } }), cancel: async () => {} },
    findPoint: async at => column(at) === column(A) ? mid : column(at) === column(mid) ? A : toward(at, 10),
    walkTo: async (point, { relayId }) => {
      stand(point)
      if (point !== mid) return { ok: true }
      proved++
      return { ok: true, relayProof: { confirmed: true, source: 'server_position_volume', feet: { ...mid }, radius: 0.2, operationId: relayId, requestId: 'r' + proved, scope, generation: 1, observedAt: ++clock } }
    },
    detour: async () => { detours++; stand(toward(feet(), 9)); return { ok: true, code: 'DETOUR_BUILT' } }
  })
  travel.start({ destination: MINE })
  const until = Date.now() + 8000
  while (travel.status().busy && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(travel.status().phase, 'arrived', logs.slice(-4).join(' / '))
  assert.equal(proved, 3)
  assert.equal(detours, 1)
  assert.ok(logs.some(text => /歩きが同じ場所 \(9854, 10162\) へ 3 回戻りました/.test(text)), logs.join('\n'))
})

test('a column is a round at its third walk; passing it twice is not, and only the last columns are kept', () => {
  const circle = createTripCircle({ keep: 3 })
  assert.equal(circle.round(circle.arrived({ x: 1.2, z: 1.9 })), false)
  assert.equal(circle.round(circle.arrived({ x: 1.8, z: 1.1 })), false, 'the second time in the column')
  assert.equal(circle.round(circle.arrived({ x: 1.5, z: 1.5 })), true)
  for (const x of [10, 11, 12]) circle.arrived({ x, z: 0 })
  assert.equal(circle.arrived({ x: 1.5, z: 1.5 }), 1, 'a column passed long ago is forgotten')
  // Six rounds without coming eight metres nearer; nearer starts the count again.
  const far = createTripCircle()
  assert.deepEqual([50, 52, 50, 52, 50].map(m => far.spent(m)), [false, false, false, false, false])
  assert.equal(far.spent(41), false, 'nine metres nearer')
  assert.deepEqual([41, 40, 41, 40].map(m => far.spent(m)), [false, false, false, false])
  assert.equal(far.spent(41), true)
})

// Real Realm 2026-11-30 13:50-13:52 JST, a pit at y 60 beside the base: the relay walk went two blocks up and was
// corrected (POINT_REPLAN), then no relay point was found and the chunk leg walked 4.3 m back to (15311, 60, 11522),
// every five seconds. Each chunk leg counted as moved; the detour was never asked.
test('chunk legs that end in the same column three times ask for the detour instead of counting as moved', async () => {
  const P = { x: 15311.4, y: 60, z: 11522.5 }, Q = { x: 15312.6, y: 62, z: 11524.1 }, DEST = { x: 15282, z: 11543 }
  const state = { phase: 'spawned', health: 20, position: { x: P.x, y: P.y + 1.62, z: P.z } }
  const feet = () => ({ x: state.position.x, y: state.position.y - 1.62, z: state.position.z })
  const stand = p => { state.position = { x: p.x, y: p.y + 1.62, z: p.z } }
  const logs = [], detours = []
  let chunks = 0, out = false
  const travel = createLongTravel({
    getState: () => state, log: text => logs.push(text), save: async () => {}, pollMs: 1, stopWhenBlocked: true,
    sleep: () => new Promise(resolve => setImmediate(resolve)),
    chunkTravel: { start: async () => { chunks++; if (!out) stand(P) }, status: () => out ? { busy: false, phase: 'failed', error: { code: 'CHUNK_TRAVEL_NO_ROUTE' } } : { busy: false, phase: 'arrived', serverConfirmed: true }, cancel: async () => {} },
    findPoint: async at => out ? { x: at.x + (DEST.x - at.x) * 0.5, y: at.y, z: at.z + (DEST.z - at.z) * 0.5 } : column(at) === column(P) ? Q : null,
    walkTo: async point => { stand(out ? point : Q); return out ? { ok: true } : { ok: false, code: 'POINT_REPLAN' } },
    detour: async () => { detours.push(column(feet())); out = true; stand({ x: 15305, y: 72, z: 11528 }); return { ok: true, code: 'DETOUR_CLIMBED' } }
  })
  travel.start({ destination: DEST })
  const until = Date.now() + 8000
  while (travel.status().busy && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(travel.status().phase, 'arrived', logs.slice(-5).join(' / '))
  assert.equal(detours.length, 1, 'one detour leaves the pit')
  assert.ok(chunks <= 4, `the third chunk leg back to the pit floor is the round (${chunks})`)
  assert.ok(logs.some(text => /区間の移動が同じ場所 \(15311, 11522\) へ 3 回戻りました/.test(text)), logs.join('\n'))
})
