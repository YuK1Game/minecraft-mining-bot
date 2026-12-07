'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { ladderSupportStand } = require('../src/modes/mining/mine-ports')
const { visibleMinePlacement } = require('../src/modes/mining/mine-actions')

const B = name => ({ known: true, name: `minecraft:${name}`, boundingBox: name === 'air' || name === 'ladder' ? 'empty' : 'block', properties: name === 'ladder' ? { facing_direction: 4 } : {}, extra: [] })

// Live 2026-12-08 04:52-05:12 JST: the Bot held the top rung (Y75) of an unfinished ladder at (15360,11501), feet Y74.88,
// and the wall behind the next rung (15361,76,11501) was air. Only a wall cell one up from the feet was allowed from the
// rung, so 「MINE_FINISH_STAND_UNAVAILABLE」 repeated 35 times.
test('the wall behind the next rung is placed from the rung the Bot holds when it is in sight', () => {
  const cells = new Map()
  const set = (x, y, z, n) => cells.set(`${x},${y},${z}`, B(n))
  for (let y = 72; y <= 75; y++) { set(15360, y, 11501, 'ladder'); set(15361, y, 11501, 'cobblestone') }
  set(15361, 77, 11501, 'stone')
  for (const [x, z] of [[15359, 11501], [15360, 11500], [15360, 11502]]) for (let y = 72; y <= 76; y++) set(x, y, z, 'stone')
  const block = p => cells.get(`${p.x},${p.y},${p.z}`) ?? B(p.y >= 76 ? 'air' : 'stone')
  const shaft = { topY: 77, columns: [{ x: 15360, z: 11501 }, { x: 15359, z: 11501 }], ladder: { x: 15360, z: 11501, face: 4, support: { x: 15361, z: 11501 } } }
  const request = { position: { x: 15361, y: 76, z: 11501 }, name: 'minecraft:cobblestone', supportPurpose: 'ladder_support' }
  const feet = { x: 15360.3, y: 74.88, z: 11501.5 }
  assert.equal(ladderSupportStand({ shaft, depth: -55, request, feet, block }), true)
  assert.ok(visibleMinePlacement(block, request, feet), 'the wall cell is in sight from the rung')
  // Three cells up is still out of the rung's range.
  assert.equal(ladderSupportStand({ shaft, depth: -55, request: { ...request, position: { ...request.position, y: 77 } }, feet, block }), false)
})
