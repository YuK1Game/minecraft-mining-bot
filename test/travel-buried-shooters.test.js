'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { buried } = require('../src/travel/buried-shooters')

// A world of stone up to y 62 and air above it, all received.
const ground = (x, y, z) => y <= 62 ? { name: 'stone', known: true, boundingBox: 'block' } : { name: 'air', known: true, boundingBox: 'empty' }

// Live 2026-12-12 01:53-02:04 JST: skeletons at y 34-56 under a bay at y 64 fenced the surface road.
test('a shooter in a cave well under the feet does not guard the surface road', () => {
  const feet = { x: 16149.5, y: 64, z: 12412.5 }
  for (const y of [34, 44, 56]) assert.equal(buried(ground, { x: 16161.5, y, z: 12407.5 }, feet), true, String(y))
})

test('a shooter level with the feet, above them, or under the open sky is still avoided', () => {
  const feet = { x: 0.5, y: 63, z: 0.5 }
  assert.equal(buried(ground, { x: 10.5, y: 63, z: 0.5 }, feet), false, 'level, on the surface')
  assert.equal(buried(ground, { x: 10.5, y: 60, z: 0.5 }, feet), false, 'only 3 m below')
  const pit = (x, y, z) => x === 10 && z === 0 && y > 40 ? { name: 'air', known: true, boundingBox: 'empty' } : ground(x, y, z)
  assert.equal(buried(pit, { x: 10.5, y: 41, z: 0.5 }, { x: 0.5, y: 63, z: 0.5 }), false, 'at the bottom of an open pit it can shoot up')
  assert.equal(buried(ground, null, feet), false)
  // Terrain is received only up to y 95: an open valley 10 m below is still the sky (RC check 2026-12-12 02:05 JST).
  const partly = (x, y, z) => y > 95 ? { name: 'air', known: false } : x >= 10 && y > 52 ? { name: 'air', known: true, boundingBox: 'empty' } : ground(x, y, z)
  assert.equal(buried(partly, { x: 12.5, y: 53, z: 0.5 }, feet), false, 'an open valley under unreceived sky')
})
