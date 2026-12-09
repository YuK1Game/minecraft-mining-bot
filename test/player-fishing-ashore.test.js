'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createAshoreWatch, restAfterAshore, SETTLE_MS } = require('../src/modes/fishing/fishing-ashore')

const world = (x, y, z) => {
  if (y === 72 && z <= 14) return { known: true, name: 'minecraft:water' }
  if (y <= 71) return { known: true, name: 'minecraft:stone' }
  if (z >= 20) return { known: false }
  return { known: true, name: 'minecraft:air' }
}

test('a bobber lying still on the stone beside the water is called ashore after it settled', () => {
  let t = 0
  const ashore = createAshoreWatch(world, () => t)
  const hook = { position: { x: 17.5, y: 72.0, z: 16.1 } }
  assert.equal(ashore(hook), false)
  t = SETTLE_MS - 1
  assert.equal(ashore(hook), false)
  t = SETTLE_MS
  assert.equal(ashore(hook), true)
})

test('a bobber in the water, one still moving and one over cells not received are never called ashore', () => {
  let t = 0
  const floating = createAshoreWatch(world, () => t)
  const wet = { position: { x: 17.5, y: 72.9, z: 13.5 } }
  floating(wet); t = SETTLE_MS * 2
  assert.equal(floating(wet), false)

  t = 0
  const flying = createAshoreWatch(world, () => t)
  for (let i = 0; i < 10; i++) { t += 400; assert.equal(flying({ position: { x: 17.5, y: 74 - i * 0.2, z: 15 + i * 0.1 } }), false) }

  t = 0
  const unknown = createAshoreWatch(world, () => t)
  const far = { position: { x: 17.5, y: 72.0, z: 21.5 } }
  unknown(far); t = SETTLE_MS * 2
  assert.equal(unknown(far), false)
  assert.equal(unknown({}), false)
})

test('the second bobber ashore in a row from one stand rests it, the first does not', () => {
  const state = {}, a = { x: 1, y: 64, z: 1 }, b = { x: 2, y: 64, z: 1 }
  assert.equal(restAfterAshore(state, a), false)
  assert.equal(restAfterAshore(state, b), false, 'another stand starts its own count')
  assert.equal(restAfterAshore(state, b), true)
  assert.equal(restAfterAshore(state, b), false, 'the count starts again after the rest')
})

test('the ranking tallies the stands it left out', () => {
  const { rankFishingSpots } = require('../src/modes/fishing/fishing-spot')
  const spot = (x, z) => ({ stand: { x, y: 64, z }, water: { x, y: 63, z: z + 2 }, area: 4, sure: true })
  const tally = {}
  const ranked = rankFishingSpots([spot(0, 0), spot(20, 0), spot(40, 0)], {
    rested: { resting: stand => stand.x === 0 },
    entities: [{ hostile: true, position: { x: 21, y: 64, z: 0 } }],
    tally
  })
  assert.equal(ranked.length, 1)
  assert.deepEqual(tally, { stands: 3, resting: 1, enemies: 1 })
})
