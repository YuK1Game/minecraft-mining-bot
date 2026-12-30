'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { exitThreat, walledOff, HOLD_MAX_MS } = require('../src/travel/night-stop')

// Live 2026-12-30 15:30-17:42 JST: a skeleton in a cave beside the pit, walled off from the pit's top, held the Bot.
// World: ground (solid) up to y 99, the lid at (0, 99, 0), surface air from y 100; a closed cave at x 3..4, y 96..97.
function world ({ tunnel = false } = {}) {
  return (x, y, z) => {
    if (x === 0 && z === 0 && y >= 96 && y <= 98) return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    if (y >= 100) return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    if (x >= 3 && x <= 4 && z === 0 && y >= 96 && y <= 97) return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    if (tunnel && x === 4 && z === 0 && y >= 98 && y <= 99) return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    return { known: true, name: 'minecraft:stone', boundingBox: 'block' }
  }
}
const lid = { x: 0, y: 99, z: 0 }
const skeleton = { entityType: 'minecraft:skeleton', position: { x: 3.5, y: 98, z: 0.5 } }

test('a skeleton walled off in a cave beside the pit does not hold the exit', () => {
  // y 98 is in reach band of the exit (lid.y + 1 = 100, two down); the skeleton stands on the cave's air at y 96..97.
  skeleton.position.y = 97
  assert.equal(walledOff(lid, skeleton.position, world()), true)
  assert.equal(exitThreat(lid, [skeleton], world(), 3000, 0), null)
})

test('the same skeleton holds the exit once its cave opens to the surface', () => {
  skeleton.position.y = 98
  assert.equal(walledOff(lid, skeleton.position, world({ tunnel: true })), false)
  assert.ok(exitThreat({ ...lid, x: 0 }, [skeleton], world({ tunnel: true }), 3000, 1000))
})

test('a hold at one lid ends after its time limit', () => {
  const zombie = { entityType: 'minecraft:zombie', position: { x: 2.5, y: 100, z: 0.5 } }
  const here = { x: 10, y: 99, z: 10 }
  const open = (x, y, z) => y >= 100 ? { known: true, name: 'minecraft:air', boundingBox: 'empty' } : { known: true, name: 'minecraft:stone', boundingBox: 'block' }
  zombie.position = { x: 12.5, y: 100, z: 10.5 }
  const t0 = 5_000_000
  let t = t0
  for (; t < t0 + HOLD_MAX_MS; t += 30_000) assert.ok(exitThreat(here, [zombie], open, 3000, t), `held at ${t - t0} ms`)
  assert.equal(exitThreat(here, [zombie], open, 3000, t + 1000), null)
  // A hold not asked for a while starts afresh.
  assert.ok(exitThreat(here, [zombie], open, 3000, t + 10 * 60 * 1000))
})
