'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { builderWorld } = require('./helpers/waterguard-builder-world')
const { executeWaterguardStep } = require('../src/modes/house/waterguard-place')
const { received } = require('./helpers/waterguard-world')
const { withPillar } = require('./helpers/waterguard-rehearsal-world')

// Live 2026-11-30 05:22-05:52 JST: leaves five and six over the plot's flat floor, in reach of no stand on the ground.
test('a leaf six above a flat floor is cut from a pillar of the Bot\'s own blocks', async t => {
  const w = withPillar(builderWorld(t))
  const at = { x: w.origin.x + 8, y: w.origin.y + 6, z: w.origin.z + 8 }
  w.put(at, 'oak_leaves')
  Object.assign(w.getBlock(at.x, at.y, at.z), { boundingBox: 'block', properties: received('oak_leaves').properties })
  w.setFeet({ x: w.origin.x + 5.5, y: w.origin.y, z: w.origin.z + 8.5 })
  w.give('dirt', 16)
  const out = await executeWaterguardStep(w.ctx, { id: 'cut:test', kind: 'cut', position: at, origin: w.origin, dependencies: [], expectedCells: [], look: null }, { origin: w.origin, beforeAction: async () => true })
  assert.equal(out.status, 'completed', JSON.stringify({ out, feet: w.feet(), lines: w.lines.slice(-4) }))
  assert.equal(w.getBlock(at.x, at.y, at.z).name, 'minecraft:air')
  assert.ok(w.feet().y > w.origin.y, 'from higher than the floor')
})
