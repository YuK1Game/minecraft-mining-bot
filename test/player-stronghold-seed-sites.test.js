'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { predict } = require('../vendor/bedrock-strongholds')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { frames } = require('../src/modes/dragon-stronghold-navigation')

const village = { x: 1473, z: -794 }
const alternative = { x: 14877, z: 11348 }
const start = { x: 0, y: 65, z: 0 }
function realm (s, from) {
  const raw = { phase: 'spawned', health: 20, dimension: 'overworld', profile: 'p', realm: { id: 'r' },
    version: '1.26.70', connectionId: 's', startedAt: 'start', runtimeEntityId: '12', lifecycle: { deathId: 0 } }
  let feet = from
  const trips = [], cells = new Set()
  const record = { stage: 'stronghold', stronghold: s }
  const ctx = {
    shared: {}, memory: record, cancelled: () => false, getFeet: () => feet, hands: {},
    getBlock: (x, y, z) => cells.has([x, y, z].join(',')) ? { name: 'minecraft:end_portal_frame', known: true }
      : cells.size && y >= -32 && y < -16 ? { name: 'minecraft:stone', known: true } : { known: false },
    runtime: { raw: () => raw, mineState: () => raw, mineObserve: async () => {},
      host: () => ({ meta: { startGame: { seed: 12345n } } }),
      inventory: () => ({ known: true, items: [{ name: 'minecraft:ender_eye', slot: 2, count: 12 }] }) },
    operations: { quarry: { travelStatus: () => ({ busy: false }) },
      interactions: { useDragonItem: () => assert.fail('never throw') } },
    travelTo: async ({ destination }) => { trips.push(destination); return { phase: 'moving' } }
  }
  return { trips, raw, ctx, cells, arrive: to => { feet = to }, step: () => createDragonStronghold(ctx).step(record) }
}

test('offline biome and layout calculation is deterministic for positive, signed and unsigned seeds', async () => {
  const sites = await predict(12345n, [{ x: 14856, z: 11336 }])
  assert.deepEqual(sites.villages[0], village)
  assert.deepEqual(sites.remote, [alternative])
  assert.equal(sites.villages.length, 3)
  const signed = await predict(-12345n)
  assert.deepEqual(signed.villages[0], { x: -1022, z: 1749 })
  assert.deepEqual(await predict(String(BigInt.asUintN(64, -12345n))), signed)
  for (const seed of [null, undefined, '', '  ', true, 'bad', Number.MAX_SAFE_INTEGER + 1]) assert.equal(await predict(seed), null)
})

test('a new run travels to the nearest model candidate, and even the exact prediction needs twelve received frames', async () => {
  const s = { departed: true, kitReady: true }
  const f = realm(s, start)
  await f.step()
  assert.deepEqual(f.trips, [village])
  assert.equal(s.portal, undefined)
  assert.equal(s.rays, undefined)
  assert.equal(s.triangulated, undefined)
  f.arrive({ ...village, y: 67 })
  const portal = { ...village, y: -27 }
  const ring = frames(portal).map(p => [p.x, p.y, p.z].join(','))
  ring.slice(1).forEach(key => f.cells.add(key))
  await f.step()
  assert.equal(s.portal, undefined)
  f.cells.add(ring[0])
  for (let n = 0; n < 45 && !s.portal; n++) await f.step()
  assert.deepEqual(s.portal, portal)
  assert.equal(s.prepared, undefined)
})

test('a far-from-origin start also ranks ordinary grid portal rooms by distance', async () => {
  const s = { departed: true, kitReady: true }
  const f = realm(s, { x: 15325, y: 78, z: 11505 })
  await f.step()
  assert.deepEqual(f.trips, [alternative])
  assert.equal(s.portal, undefined)
})

test('the final walk yields to a local frame check, without breaking a night stop or treating arrival as proof', async () => {
  const s = { departed: true, kitReady: true }
  const f = realm(s, start)
  let phase = 'moving', calls = 0
  f.ctx.activity = () => {}
  f.ctx.operations.quarry.travelStatus = () => ({ busy: false, phase })
  f.ctx.travelTo = async (_job, { until }) => {
    calls++
    if (calls === 1) {
      assert.equal(until(), false)
      f.arrive({ x: village.x + 29, y: 65, z: village.z })
      phase = 'night'
      assert.equal(until(), false)
      phase = 'moving'
      assert.equal(until(), true)
      return { ended: 'found' }
    }
    assert.equal(until(), false, 'no repeated stop while approaching after a missed survey')
  }
  await f.step()
  assert.equal(s.portal, undefined)
  for (let i = 0; i < 45 && calls < 2; i++) await f.step()
  assert.equal(calls, 2)
  assert.equal(s.portal, undefined)
  assert.equal(s.frameSearch, undefined)
})

test('a saved estimate is checked first and a nearby seed site takes priority when no frames are received', async () => {
  const destination = { x: village.x + 220, z: village.z }
  const s = { departed: true, kitReady: true, destination, triangulated: true, seedGuess: { x: 3333, z: -6666 } }
  const f = realm(s, start)
  await f.step()
  assert.deepEqual(f.trips, [destination])
  f.arrive({ ...destination, y: 65 })
  for (let n = 0; n < 48 && f.trips.length === 1; n++) await f.step()
  assert.deepEqual(f.trips[1], village)
  assert.equal(s.portal, undefined)
})

test('a cancelled prediction does not redirect travel or change the persistent record', async () => {
  const s = { departed: true, kitReady: true }
  const f = realm(s, start)
  const result = f.step()
  setImmediate(() => { f.ctx.cancelled = () => true })
  await result
  assert.equal(f.trips.length, 0)
  assert.equal(s.portal, undefined)
  assert.equal(s.seedGuess, undefined)
})

test('reconnection during the local calculation discards the old world candidates', async () => {
  const s = { departed: true, kitReady: true }
  const f = realm(s, start)
  const result = f.step()
  setImmediate(() => { f.raw.connectionId = 'new-connection' })
  await result
  assert.equal(f.trips.length, 0)
  assert.equal(s.seedSites, undefined)
  assert.equal(s.portal, undefined)
})
