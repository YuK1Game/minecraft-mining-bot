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
