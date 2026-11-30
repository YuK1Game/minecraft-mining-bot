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
