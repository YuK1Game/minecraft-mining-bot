'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: turn } = require('node:timers/promises')
const { createLongTravel } = require('../src/travel/long-travel')
const { createLongTravelRuntime } = require('../src/runtime/long-travel-runtime')
const { observedScope } = require('../src/movement/server-position-verifier')

const feet = x => ({ x, y: 64, z: 0.5 })
const head = x => ({ ...feet(x), y: 65.62 })
const stamp = n => new Date(n).toISOString()

// The two sources deliberately differ. Only the final chunk witness is newer
// than the last raw packet, and the predicted pose alone proves nothing.
function fixture ({ alter, before, ...options } = {}) {
  let clock = 60000, generation = 2, n = 0, pass = 0, result
  const state = { phase: 'spawned', profile: 'test', realm: { id: '1' }, startedAt: stamp(1), dimension: 'overworld',
    connectionId: 'a', runtimeEntityId: '2', health: 20, lifecycle: { deathId: 0 } }
  const raw = { ...state, position: head(0.5), positionSource: 'move_player', positionUpdatedAt: stamp(10) }
  const working = { ...state, position: head(0.5), positionSource: 'client_prediction', positionServerConfirmed: false }
  const snapshot = () => ({ ...working, rawServerPosition: raw.position, rawServerPositionUpdatedAt: raw.positionUpdatedAt })
  const receive = x => Object.assign(raw, { position: head(x), positionUpdatedAt: stamp(++clock) })
  const records = [], saved = [], steps = [], arrivals = [], starts = []
  const inputs = { raw, working, receive, reset: () => { generation++ }, tick: () => ++clock }
  const travel = createLongTravel({
    getState: snapshot, getConfirmedState: () => raw, generation: () => generation, now: () => clock,
    beforeLeg: async params => { await turn(); return before?.({ ...inputs, pass: ++pass, params }) },
    sleep: async ms => { clock += ms; await turn() }, chunkTries: 1, maxFailuresInRow: 1, stopWhenBlocked: true, maxLegs: 8,
    chunkTravel: {
      start ({ area }) {
        const operationId = 'test-' + (++n)
        const x = area.x1 * 16 + 2.5
        working.position = head(x)
        result = { operationId, area, busy: false, phase: 'arrived', serverConfirmed: true, legs: 3,
          positionProof: { source: 'server_position_volume', confirmed: true, radius: 0.2, feet: feet(x),
            generation, scope: observedScope(working), observedAt: ++clock } }
        alter?.({ ...inputs, result, x, n })
        return { operationId }
      },
      status: () => result
    },
    record: row => records.push(row), save: item => saved.push(item),
    trail: { begin: p => starts.push(p), step: p => steps.push(p), arrive: p => arrivals.push(p) },
    ...options
  })
  async function run (destination = feet(500.5)) {
    travel.start({ destination })
    for (let i = 0; i < 100 && travel.status().busy; i++) await turn()
    if (travel.status().busy) { await travel.cancel(); assert.fail('trip exceeded its bounded passes') }
    return travel.status()
  }
  return { ...inputs, run, travel, snapshot, records, saved, steps, arrivals, starts }
}

for (const relay of [false, true]) test(`distinct chunk witnesses are not repeated visits to one stale column (relay=${relay})`, async () => {
  const f = fixture(relay ? { findPoint: () => feet(1.5), walkTo: () => ({ ok: false, code: 'POINT_REPLAN' }) } : {})
  const out = await f.run()
  assert.equal(out.reason, 'LONG_TRAVEL_LEG_LIMIT')
  assert.equal(out.legs, 8)
  assert.equal(out.remaining, 243, 'upper bound includes uncertainty')
  assert.equal(f.records.filter(row => row.code === 'POINT_REPLAN').length, relay ? 16 : 0)
  const legs = f.records.filter(row => row.moved)
  assert.deepEqual(legs.map(row => row.remainingAfter), [467, 435, 403, 371, 339, 307, 275, 243])
  assert.deepEqual(legs.slice(1).map(row => row.remainingBefore), legs.slice(0, -1).map(row => row.remainingAfter))
  assert.ok(legs.every(row => row.via === 'chunk' && row.to === null))
  assert.ok(f.saved.every(s => s.lastPosition === null))
  assert.deepEqual(f.steps, [])
  assert.deepEqual(f.raw.position, head(0.5))
})

test('a verified volume is not an exact final arrival, even within the destination radius', async () => {
  const f = fixture({ maxLegs: 1 })
  const out = await f.run(feet(34.5))
  assert.equal(out.phase, 'stopped')
  assert.equal(out.remaining, 1)
  assert.deepEqual(f.arrivals, [])
})

test('a new packet supersedes the checkpoint and can establish actual arrival', async () => {
  const f = fixture({ before: ({ pass, receive }) => { if (pass === 2) receive(34.5) } })
  const out = await f.run(feet(34.5))
  assert.equal(out.phase, 'arrived')
  assert.deepEqual(f.arrivals, [feet(34.5)])
  assert.deepEqual(f.steps, [])
})

test('a matching packet received at the end of a chunk wins over its rounded witness', async () => {
  const f = fixture({ alter: ({ receive, x }) => receive(x + 0.01) })
  assert.equal((await f.run(feet(34.5))).phase, 'arrived')
  assert.deepEqual(f.steps, [feet(34.51)])
  assert.deepEqual(f.records[0].to, { x: 35, y: 64, z: 1 })
})

for (const [why, invalidate] of Object.entries({
  missing: ({ result }) => { delete result.positionProof },
  predicted: ({ result }) => { result.positionProof.source = 'client_prediction' },
  denied: ({ result }) => { result.positionProof.confirmed = false },
  old: ({ result }) => { result.positionProof.observedAt -= 100 },
  future: ({ result }) => { result.positionProof.observedAt += 100 },
  radius: ({ result }) => { result.positionProof.radius = 3 },
  location: ({ result }) => { result.positionProof.feet = feet(0.5) },
  area: ({ result, working }) => { result.positionProof.feet = feet(100.5); working.position = head(100.5) },
  operation: ({ result }) => { result.operationId = 'unrelated' },
  scope: ({ result }) => { result.positionProof.scope = 'unrelated' },
  generation: ({ reset }) => reset(),
  respawn: ({ working }) => { working.lifecycle = { deathId: 1 } },
  damage: ({ working }) => { working.health-- },
  correction: ({ receive }) => receive(1.5),
  stationary: ({ result }) => { result.legs = 0 }
})) test(`no trip leg from an unusable chunk witness: ${why}`, async () => {
  const f = fixture({ alter: input => {
    if (input.n === 1) invalidate(input)
    else Object.assign(input.result, { phase: 'failed', error: { code: 'CHUNK_TRAVEL_NO_ROUTE' } })
  }, maxLegs: 1 })
  const out = await f.run()
  assert.equal(out.legs, 0)
  assert.equal(out.phase, 'stopped')
  assert.deepEqual(f.steps, [])
  assert.ok(f.records.every(row => !row.moved))
})

test('a contradicted old packet cannot finish the trip; a newer genuine packet can', async () => {
  let ports, nextPass = 0
  const f = fixture({ chunkTries: 0, maxFailuresInRow: 2,
    before: async ({ params, pass, receive, working }) => {
      nextPass = pass
      if (pass === 2) { receive(0.5); working.position = head(0.5) }
      return ports.beforeLeg(params)
    },
    rawContradicted: (state, raw) => ports.rawContradicted?.(state, raw)
  })
  f.working.position = head(33.5)
  const rt = {
    host: { shared: { worldTime: { source: 'server_set_time', ticks: 1000 }, vitals: { hunger: 20 } }, log: () => {} },
    working: f.snapshot, quarryState: f.snapshot, raw: () => f.raw, allActors: () => [],
    reconcilePlanningOrigin: () => nextPass === 2 ? { checked: false } : ({ workingOk: true, receivedOk: false, apart: 33, stale: true, working: feet(33.5) }),
    require: name => name === './travel/long-travel' ? { createLongTravel: args => { ports = args; return { status: () => ({ busy: false }) } } }
      : name.startsWith('node:') ? require(name) : require('../src/' + name.slice(2))
  }
  createLongTravelRuntime(rt).ensureLongTravel()
  const out = await f.run(feet(0.5))
  assert.equal(nextPass, 2)
  assert.equal(out.phase, 'arrived')
  assert.equal(f.records[0].remainingAfter, null)
  assert.deepEqual(f.arrivals, [feet(0.5)])
})

test('an intermediate packet does not erase the later scoped endpoint', async () => {
  const f = fixture({ maxLegs: 1, alter: ({ x, receive, result, tick }) => {
    receive(x - 6)
    // Both the intermediate packet and final witness fit inside this leg.
    result.positionProof.observedAt = tick()
  } })
  const out = await f.run()
  assert.equal(out.legs, 1)
  assert.equal(out.remaining, 467)
  assert.deepEqual(f.steps, [])
})

test('three genuine returns to the same verified column still ask for another way', async () => {
  const f = fixture({ before: ({ working, pass }) => { working.position = head(pass + 0.5) } })
  const out = await f.run()
  assert.equal(out.legs, 2)
  assert.equal(f.records[2].code, 'CHUNK_LOOP')
})

test('a new life does not inherit a prior chunk endpoint', async () => {
  const f = fixture({ maxLegs: 1, before: ({ pass, working, receive }) => {
    if (pass === 2) { working.lifecycle = { deathId: 1 }; receive(12.5) }
  } })
  const out = await f.run()
  assert.equal(out.remaining, 488)
})

test('a matching packet from just before the final witness can still establish arrival', async () => {
  const f = fixture({ maxLegs: 1, alter: ({ x, receive, result, tick }) => {
    receive(x + 0.01)
    result.positionProof.observedAt = tick()
  } })
  const out = await f.run(feet(34.5))
  assert.equal(out.phase, 'arrived')
  assert.deepEqual(f.arrivals, [feet(34.51)])
})

test('an in-place check grants neither movement nor a detour from outdated candidates', async () => {
  let starts = 0, detours = 0
  const f = fixture({ chunkTries: 3, alter: ({ result }) => { starts++; result.legs = 0 }, detour: () => { detours++ } })
  assert.equal((await f.run()).legs, 0)
  assert.equal(starts, 1)
  assert.equal(detours, 0)
  assert.equal(f.records[0].code, 'CHUNK_TRAVEL_IN_PLACE')
})

test('a chunk witness straddling a column boundary is not an exact column visit', async () => {
  const f = fixture({ maxLegs: 3, before: ({ working, pass }) => { working.position = head(pass + 0.5) },
    alter: ({ result, working }) => { result.positionProof.feet = feet(34.01); working.position = head(34.01) } })
  const out = await f.run()
  assert.equal(out.legs, 3)
  assert.ok(f.records.every(r => r.code !== 'CHUNK_LOOP'))
  assert.deepEqual(f.steps, [])
})

test('a fresh origin after two stale walks is not a third failure triggering old chunk candidates', async () => {
  let walks = 0, chunks = 0
  const f = fixture({
    rawContradicted: (_, raw) => raw.positionUpdatedAt === stamp(10),
    findPoint: at => feet(at.x + 10),
    walkTo: point => {
      f.working.position = head(point.x)
      if (++walks < 3) return { ok: false, code: 'POINT_REPLAN' }
      f.receive(point.x)
      return { ok: true }
    },
    alter: () => { chunks++ }
  })
  const out = await f.run(feet(65.5))
  assert.equal(chunks, 0)
  assert.equal(out.phase, 'arrived')
  assert.equal(walks, 5)
  assert.equal(out.legs, 2, 'only the two walks after a known origin are credited')
  assert.deepEqual(f.steps, [feet(40.5), feet(50.5)])
})
