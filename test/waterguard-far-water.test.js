'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { waterSources } = require('../src/modes/house/waterguard-place')

// Live 2026-12-01 05:48 JST: the water recorded 64 m from the base was not received from the base, counted as "not
// there", and struck off without a step taken toward it.
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', properties: {}, extra: [] }
const origin = { x: 0, y: 64, z: 0 }, feet = { x: 8.5, y: 65, z: 8.5 }, far = { x: 70, y: 62, z: 60 }

test('a remembered source too far to be received is still a source to go to', () => {
  const getBlock = (x, y, z) => Math.hypot(x - 8, z - 8) > 40 ? { known: false } : air
  assert.deepEqual(waterSources(getBlock, feet, origin, [far]), [far])
})

test('a remembered source whose cell is received as something else is gone', () => {
  assert.deepEqual(waterSources(() => air, feet, origin, [far]), [])
})

// Live 2026-12-01 05:57-06:02 JST: at the base with an empty bucket, the water check waited for the terrain of its source
// 64 m away to be received.
test('with the source too far to be received the water check asks for the refill trip instead of waiting', () => {
  const { planWaterCheck } = require('../src/modes/house/waterguard-water-ready')
  const getBlock = (x, y, z) => Math.hypot(x - 8, z - 8) > 40 ? { known: false } : air
  const ctx = { shared: {}, getBlock, getFeet: () => feet, getInventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:bucket', count: 1 }] }) }
  const state = { origin, starter: { upgrade: { waterSource: far } } }
  const out = planWaterCheck(ctx, state, { full: { waterlogging: [] } })
  assert.equal(out.probeStep?.kind, 'refill', JSON.stringify(out))
  assert.deepEqual(out.probeStep.position, far)
  const near = planWaterCheck({ ...ctx, getBlock: () => air }, state, { full: { waterlogging: [] } })
  assert.equal(near.code, 'WATERGUARD_WATER_SOURCE_UNCONFIRMED', 'received and not water: as before')
})
