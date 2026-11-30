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
