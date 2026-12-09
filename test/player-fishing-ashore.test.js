'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createAshoreWatch, SETTLE_MS } = require('../src/modes/fishing/fishing-ashore')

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
