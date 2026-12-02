'use strict'
// A body standing on a waterlogged solid floor is dry (src/movement/water-ledges.js wetColumn).
//
// Real Realm 2026-12-02 10:00-13:00 JST: the floor of the waterguard base is cobblestone top slabs with water in
// their second layer. The Bot stood on it at (15337.49, 79, 11519.56); the server said it was not in water, but
// the trip check read the slab below as water, so every trip began with 「長距離移動の前に水から上がります」, the exit
// was refused with "Water exit starts only in water" and the trip ended with 「水から上がれないため、長距離移動を始めません」
// about 4,800 times in three hours.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { wetColumn } = require('../src/movement/water-ledges')
const { wet } = require('../src/modes/player-water')

const WATER = { name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 0 } }
const AIR = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const SLAB = { known: true, name: 'minecraft:cobblestone_slab', boundingBox: 'block', properties: { 'minecraft:vertical_half': 'top' }, extra: [WATER] }
const FEET = { x: 15337.49, y: 79, z: 11519.561 }

const world = below => (x, y, z) => (y === 78 ? below : y < 78 ? { known: true, name: 'minecraft:cobblestone', boundingBox: 'block', extra: [] } : AIR)

test('on a waterlogged top slab floor the body is dry', () => {
  assert.equal(wetColumn(world(SLAB), FEET), null)
  assert.equal(wet(world(SLAB), FEET), false)
})

test('bobbing over plain water and over seagrass is still wet', () => {
  assert.equal(wet(world({ known: true, ...WATER, extra: [] }), FEET), true)
  assert.equal(wet(world({ known: true, name: 'minecraft:seagrass', boundingBox: 'empty', extra: [WATER] }), FEET), true)
})
