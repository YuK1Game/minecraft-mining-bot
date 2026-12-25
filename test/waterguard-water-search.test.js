'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { searchWater, nextDestination, RING_M } = require('../src/modes/house/waterguard-water-search')

const origin = { x: 15325, y: 78, z: 11505 }
const from = d => Math.hypot(d.x - origin.x - 8, d.z - origin.z - 8)

// Live 2026-11-30 14:41-15:17 JST: 48 m east, south, west and north of where the Bot stood, a square, for 35 minutes.
test('the search goes out from the base in rings and does not come back to where it has been', () => {
  const seen = new Set()
  for (let turn = 0; turn < 24; turn++) {
    const d = nextDestination(origin, turn), ring = 1 + Math.floor(turn / 8)
    assert.ok(Math.abs(from(d) - ring * RING_M) <= 2, `turn ${turn}: ${from(d)}`)
    assert.equal(seen.has(`${d.x},${d.z}`), false)
    seen.add(`${d.x},${d.z}`)
  }
})

test('each trip takes the next heading, the turn is kept in the saved state, and a found source ends the trip', async () => {
  const trips = [], lines = []
  const state = { origin, starter: { upgrade: {} } }
  let saves = 0
  const ctx = { saveMine: async () => { saves++; return true }, cancelled: () => false, log: text => lines.push(text), travelTo: async (input, options) => { trips.push({ ...input.destination, until: options.until() }) } }
  assert.equal(await searchWater(ctx, state, { found: () => false }), true)
  assert.equal(await searchWater(ctx, state, { found: () => true }), true)
  assert.equal(state.starter.upgrade.waterSearch.turn, 2)
  assert.notDeepEqual({ x: trips[0].x, z: trips[0].z }, { x: trips[1].x, z: trips[1].z })
  assert.deepEqual(trips.map(t => t.until), [false, true])
  assert.match(lines[0], /拠点から 64m/)
  assert.equal(saves, 2, 'the turn is saved before each trip')
  assert.equal(await searchWater({ ...ctx, travelTo: null }, state, { found: () => false }), false, 'no trip: the caller falls back')
})

// Live 2026-12-25 JST: from a hill base at y 117 the rings went 64 and 128 m out ten times in 70 minutes while the sea
// lay 23-41 m from the plot at y 62; the map the host records held it.
test('the search goes first to the water the map holds, at its height, then out in rings', async () => {
  const trips = [], lines = []
  const state = { origin, starter: { upgrade: {} } }
  const places = [{ x: 15310, y: 62, z: 11490, along: 23, climb: -16 }, { x: 15300, y: 62, z: 11540, along: 40, climb: -16 }]
  const mapWater = ({ tried, realm }) => { assert.equal(realm, 21225335); return places.filter(p => !tried.some(t => t.x === p.x && t.z === p.z)) }
  let saves = 0
  const ctx = { runtime: { raw: () => ({ realm: { id: 21225335 } }) }, saveMine: async () => { saves++; return true }, cancelled: () => false, log: text => lines.push(text),
    travelTo: async (input, options) => { trips.push({ ...input.destination, until: options.until() }) } }
  assert.equal(await searchWater(ctx, state, { found: () => false, mapWater }), true)
  assert.deepEqual(trips[0], { x: 15310, y: 63, z: 11490, until: false })
  assert.match(lines[0], /地図に記録した水場 \(15310, 62, 11490\) へ向かいます（拠点から 23m・高さの差 -16・1 か所目）/)
  assert.equal(state.starter.upgrade.waterSearch.turn, 0, 'the rings wait')
  await searchWater(ctx, state, { found: () => false, mapWater })
  assert.deepEqual({ x: trips[1].x, y: trips[1].y, z: trips[1].z }, { x: 15300, y: 63, z: 11540 })
  await searchWater(ctx, state, { found: () => false, mapWater })
  assert.equal(trips[2].y, undefined, 'with the map\'s places spent, the rings')
  assert.equal(state.starter.upgrade.waterSearch.turn, 1)
  assert.equal(saves, 3, 'each place is kept before its trip')
})

test('no more than MAP_TRIES places of the map are tried before the rings', async () => {
  const { MAP_TRIES } = require('../src/modes/house/waterguard-water-search')
  const state = { origin, starter: { upgrade: { waterSearch: { turn: 0, mapTried: Array.from({ length: MAP_TRIES }, (_, i) => ({ x: i * 100, y: 62, z: 0 })) } } } }
  const trips = []
  const ctx = { runtime: { raw: () => ({ realm: { id: 1 } }) }, saveMine: async () => true, cancelled: () => false, log: () => {}, travelTo: async input => { trips.push(input.destination) } }
  await searchWater(ctx, state, { found: () => false, mapWater: () => [{ x: 1, y: 62, z: 1, along: 5, climb: 0 }] })
  assert.equal(trips[0].y, undefined)
})

test('a trip that ended above the water records the source at the place the map sent it to', async () => {
  const { surveyWater } = require('../src/modes/house/waterguard-stages')
  const base = { x: 220, y: 117, z: 120, rotation: 0, blueprint: 'waterguard-storage-rooftop', constructionStage: 'starter' }
  const state = { origin: base, starter: { upgrade: { started: false, surveying: true, waterSearch: { turn: 0, mapTried: [{ x: 212, y: 62, z: 128 }] } } } }
  const block = (name, extra = {}) => ({ known: true, name, boundingBox: name === 'minecraft:stone' ? 'block' : 'empty', properties: {}, extra: [], ...extra })
  const water = block('minecraft:water', { properties: { liquid_depth: 0 } }), stone = block('minecraft:stone'), air = block('minecraft:air')
  // The sea at y 62 from x 212 westward, 15 deep, under a cliff to y 74; the Bot stopped on the cliff 13 over it.
  const getBlock = (x, y, z) => x <= 212 ? (y <= 62 && y >= 48 ? water : y < 48 ? stone : air) : y <= 74 ? stone : air
  const ctx = { getBlock, getFeet: () => ({ x: 214.5, y: 75, z: 128.5 }), cancelled: () => false, log: () => {},
    runtime: { raw: () => ({ profile: 'p', realm: { id: 1 }, dimension: 'overworld', connectionId: 1, startedAt: 1, runtimeEntityId: 1 }) } }
  const out = await surveyWater(ctx, state)
  assert.equal(out.code, 'WATERGUARD_UPGRADE_WATER_FOUND')
  assert.deepEqual(state.starter.upgrade.waterSource, { x: 212, y: 62, z: 128 })
  assert.equal(state.starter.upgrade.surveying, undefined)
})
