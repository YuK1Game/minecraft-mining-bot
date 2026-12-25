'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { builderWorld } = require('./helpers/waterguard-builder-world')
const { runWaterguard, progressOf, returnOnFoot, near } = require('../src/modes/house/waterguard-runtime')
const { accessLayout } = require('../src/modes/house/waterguard-access')

// Live 2026-11-30 04:18 JST: on a hilltop 36 above the plot and 19 m beside it the long trip answered "arrived" at
// once, the build answered "not at the plot" and asked for the trip again, twice a second (598 trips in all).
test('from a hilltop over the plot the way back is walked down, not asked of the long trip again', async t => {
  const w = builderWorld(t), state = progressOf(w.ctx)
  await runWaterguard(w.ctx, { findSite: async () => ({ ...w.origin }) })
  const point = accessLayout(w.origin).approach
  // A stepped hill beside the approach: each column one higher, 19 columns out, its top 19 above the plot.
  for (let i = 1; i <= 19; i++) for (let dz = -1; dz <= 1; dz++) for (let y = 70; y < 70 + i; y++) w.put({ x: Math.floor(point.x) + i, y, z: Math.floor(point.z) + dz }, 'stone')
  const top = { x: Math.floor(point.x) + 19 + 0.5, y: 70 + 19, z: Math.floor(point.z) + 0.5 }
  w.setFeet(top)
  assert.equal(near(w.feet(), w.origin), false, 'too high to count as at the plot')
  assert.equal(returnOnFoot(w.feet(), point), true, 'and inside the distance at which the long trip arrives without moving')
  const trips = []
  w.ctx.travelTo = async request => { trips.push(request) }
  let last = null
  for (let i = 0; i < 12 && !near(w.feet(), w.origin); i++) last = await runWaterguard(w.ctx)
  assert.deepEqual(trips, [], 'no long trip is asked for')
  assert.equal(near(w.feet(), w.origin), true, JSON.stringify({ feet: w.feet(), last, lines: w.lines.slice(-4) }))
})

test('farther than the trip\'s arrival distance the long trip is still the way back', () => {
  assert.equal(returnOnFoot({ x: 100, y: 64, z: 0 }, { x: 0, y: 64, z: 0 }), false)
  assert.equal(returnOnFoot(null, { x: 0, y: 64, z: 0 }), false)
})

// Live 2026-12-25 JST: the sea 55 blocks under a hill base, 23-41 m from the plot; the walk back climbs 6 a call.
test('far under the plot the way back is the trip to the plot\'s height; a trip that did not climb gives way to the walk', async t => {
  const w = builderWorld(t)
  progressOf(w.ctx)
  await runWaterguard(w.ctx, { findSite: async () => ({ ...w.origin }) })
  const point = accessLayout(w.origin).approach
  // An air pocket on stone 40 under the approach and 10 m beside it.
  const pocket = { x: Math.floor(point.x) + 10, y: Math.floor(point.y) - 40, z: Math.floor(point.z) }
  for (const dy of [0, 1]) w.put({ ...pocket, y: pocket.y + dy }, 'air')
  w.put({ ...pocket, y: pocket.y - 1 }, 'stone')
  const down = { x: pocket.x + 0.5, y: pocket.y, z: pocket.z + 0.5 }
  w.setFeet(down)
  assert.equal(returnOnFoot(w.feet(), point), false, 'within the trip\'s arrival distance, but 40 under')
  assert.equal(returnOnFoot({ x: point.x + 19, y: point.y + 19, z: point.z }, point), true, 'the hilltop 19 over is still walked')
  const trips = []
  w.ctx.travelTo = async request => { trips.push(request.destination); w.setFeet({ x: point.x, y: point.y, z: point.z }) }
  const back = await runWaterguard(w.ctx)
  assert.deepEqual(trips, [{ x: point.x, y: point.y, z: point.z }], 'the trip goes to the plot\'s height')
  assert.equal(back?.code, 'WATERGUARD_RETURN')
  // The trip that ends where it began: the walk is asked in the same look, not the trip again and again.
  w.setFeet(down)
  trips.splice(0)
  w.ctx.travelTo = async request => { trips.push(request.destination) }
  const walks = [], approach = w.ctx.hands.approach
  w.ctx.hands.approach = async (target, within) => { walks.push(target); w.setFeet({ x: point.x, y: point.y, z: point.z }); return true }
  t.after(() => { w.ctx.hands.approach = approach })
  const walked = await runWaterguard(w.ctx)
  assert.equal(trips.length, 1)
  assert.equal(walks.length, 1, 'the walk up after the trip that did not climb')
  assert.equal(walked?.code, 'WATERGUARD_RETURN')
})
