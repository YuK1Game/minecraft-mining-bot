'use strict'

// A bobber lands short of the point it is thrown at. Live 2026-12-09 14:15 JST: from the stand (15319, 74, 11512)
// the water aimed at was (15317, 72, 11514) and the bobber lay on the ledge between them, 「浮きの位置 (15319.1,
// 73.00, 11514.2) のマス air・その下 stone」; no catch in 27 sessions since the evening before.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { findFishingSpots, landsInWater, isFishableWater } = require('../src/modes/fishing/fishing-spot')

const AIR = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
const STONE = { known: true, name: 'minecraft:stone', boundingBox: 'block' }
const WATER = { known: true, name: 'minecraft:water', boundingBox: 'empty' }

// A pond 4x4 at y 72 (x 14..17, z 14..17) in stone ground whose top is y 72; `special` overrides cells.
function world (special = {}) {
  return (x, y, z) => special[`${x},${y},${z}`] ?? (y === 72 && x >= 14 && x <= 17 && z >= 14 && z <= 17 ? WATER : y <= 72 ? STONE : AIR)
}
const waterAt = getBlock => (x, y, z) => isFishableWater(getBlock, x, y, z)

test('a throw over a ledge between the stand and the water is refused; one over water alone is accepted', () => {
  // The live shape: the stand two above the water, a ledge one below the stand on the way.
  const special = { '19,73,12': STONE, '19,72,13': STONE, '18,72,13': STONE }
  const getBlock = world(special)
  assert.equal(landsInWater(waterAt(getBlock), getBlock, { x: 19, y: 74, z: 12 }, { x: 17, y: 72, z: 14 }), false)
  // From the rim beside the water every cell on the way is water.
  assert.equal(landsInWater(waterAt(getBlock), getBlock, { x: 18, y: 73, z: 15 }, { x: 17, y: 72, z: 15 }), true)
  assert.equal(landsInWater(waterAt(getBlock), getBlock, { x: 18, y: 73, z: 15 }, { x: 15, y: 72, z: 15 }), true)
  // One shore cell between the stand and the water is enough to refuse.
  assert.equal(landsInWater(waterAt(getBlock), getBlock, { x: 19, y: 73, z: 15 }, { x: 17, y: 72, z: 15 }), false)
})

test('a roof over the water on the way, below the head of a higher stand, refuses the throw', () => {
  const getBlock = world({ '17,75,15': STONE, '18,74,15': STONE, '18,73,15': STONE })
  assert.equal(landsInWater(waterAt(getBlock), getBlock, { x: 18, y: 75, z: 15 }, { x: 16, y: 72, z: 15 }), false)
  const open = world({ '18,74,15': STONE, '18,73,15': STONE })
  assert.equal(landsInWater(waterAt(open), open, { x: 18, y: 75, z: 15 }, { x: 16, y: 72, z: 15 }), true)
})

test('every spot the search gives stands at the rim: nothing but water between the stand and its water', () => {
  const getBlock = world()
  const spots = findFishingSpots(getBlock, { origin: { x: 16, y: 73, z: 16 }, feet: { x: 20.5, y: 73, z: 16.5 }, baseRadius: 8, localRadius: 8, height: 2 })
  assert.ok(spots.length > 0)
  for (const { stand, water } of spots) {
    assert.ok(landsInWater(waterAt(getBlock), getBlock, stand, water), JSON.stringify({ stand, water }))
    const rim = stand.x >= 13 && stand.x <= 18 && stand.z >= 13 && stand.z <= 18
    assert.ok(rim, `stand ${JSON.stringify(stand)} is beside the pond`)
  }
})

test('a pool one cell wide is fished from the cell beside it', () => {
  const getBlock = (x, y, z) => y === 72 && x === 5 && z === 5 ? WATER : y <= 72 ? STONE : AIR
  const spots = findFishingSpots(getBlock, { origin: { x: 5, y: 73, z: 5 }, feet: { x: 7.5, y: 73, z: 5.5 }, baseRadius: 6, localRadius: 6, height: 2 })
  assert.ok(spots.length > 0)
  for (const { stand, water } of spots) assert.ok(Math.max(Math.abs(stand.x - water.x), Math.abs(stand.z - water.z)) === 1, JSON.stringify(stand))
})

test('the edge of a flow is not fished: only still water counts', () => {
  const flow = { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 5 } }
  const still = { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 0 } }
  const at = block => (x, y, z) => y === 72 ? block : y < 72 ? STONE : AIR
  assert.equal(isFishableWater(at(flow), 0, 72, 0), false)
  assert.equal(isFishableWater(at(still), 0, 72, 0), true)
  assert.equal(isFishableWater(at(WATER), 0, 72, 0), true, 'a block without the depth property is taken as received')
})

test('a throw with two more cells of water behind the water aimed at is used before one that ends at the shore', () => {
  const { findFishingSpots, sureThrow } = require('../src/modes/fishing/fishing-spot')
  // A ditch 4 long (x 0..3) and 1 wide (z 0) at y 63, ground at y 63 all round, the Bot's ground level y 64.
  const block = name => ({ known: true, name, boundingBox: name === 'minecraft:air' || name === 'minecraft:water' ? 'empty' : 'block' })
  const wet = (x, y, z) => y === 63 && x >= 0 && x <= 3 && z === 0
  const getBlock = (x, y, z) => y > 63 ? block('minecraft:air') : wet(x, y, z) ? block('minecraft:water') : block('minecraft:stone')
  assert.equal(sureThrow(wet, { x: -1, y: 64, z: 0 }, { x: 0, y: 63, z: 0 }), true)
  assert.equal(sureThrow(wet, { x: 1, y: 64, z: -1 }, { x: 1, y: 63, z: 0 }), false)
  const spots = findFishingSpots(getBlock, { origin: { x: 2, y: 64, z: 0 }, feet: { x: 2.5, y: 64, z: -2.5 } })
  assert.ok(spots.length > 0)
  assert.equal(spots[0].sure, true)
  assert.ok(spots.some(spot => spot.sure === false), 'throws without the margin stay in the list, behind the sure ones')
  assert.ok(spots.findIndex(spot => !spot.sure) > spots.findIndex(spot => spot.sure))
})

test('a stand the Bot already stands on is used before a wider water elsewhere', () => {
  const { rankFishingSpots } = require('../src/modes/fishing/fishing-spot')
  const wide = { stand: { x: 0, y: 64, z: 0 }, water: { x: 2, y: 63, z: 0 }, area: 9, sure: true }
  const here = { stand: { x: 30, y: 64, z: 0 }, water: { x: 31, y: 63, z: 0 }, area: 2, sure: false }
  const origin = { x: 0, y: 64, z: 0 }
  assert.deepEqual(rankFishingSpots([wide, here], { origin, feet: { x: 30.5, y: 64, z: 0.5 } }).map(s => s.stand.x), [30, 0])
  assert.deepEqual(rankFishingSpots([wide, here], { origin, feet: { x: 28.5, y: 64, z: 0.5 } }).map(s => s.stand.x), [0, 30])
  assert.deepEqual(rankFishingSpots([wide, here], { origin }).map(s => s.stand.x), [0, 30])
})
