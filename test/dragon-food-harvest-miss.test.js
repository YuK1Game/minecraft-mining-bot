'use strict'
// Live 2026-12-03 05:35-05:49 JST: from the shut room the walk to the farm failed at once, and the food step asked for
// the same plant for fourteen minutes (「収穫できる距離まで近づきます。」).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { harvest, missedPlant } = require('../src/modes/dragon-early-food')

test('a plant the approach failed to reach twice is left for five minutes', async () => {
  const state = {}, plant = { x: 1, y: 64, z: 2 }
  const ctx = { hands: { approach: async () => false }, cancelled: () => false }
  await harvest(ctx, plant, { name: 'minecraft:wheat' }, state)
  assert.equal(missedPlant(state, plant), false, 'one miss is tried again')
  await harvest(ctx, plant, { name: 'minecraft:wheat' }, state)
  assert.equal(missedPlant(state, plant), true)
  assert.equal(missedPlant(state, plant, Date.now() + 5 * 60000 + 1), false, 'after five minutes it is tried again')
})
