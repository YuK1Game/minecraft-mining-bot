'use strict'

// Live 2026-12-02 07:45 JST: the last slab of the floor stood over a two-cell pocket (15325, 77, 11508..11509) that a
// watered slab had dripped into; its fill could no longer be reached, the slab was never ready to water, and every
// later step of the build waited behind it.
const test = require('node:test')
const assert = require('node:assert/strict')
const { sealedPocket } = require('../src/modes/house/waterguard-blueprint')

const block = (name, properties = {}) => ({ known: true, name: `minecraft:${name}`, boundingBox: /air|water/.test(name) ? 'empty' : 'block', properties, extra: [] })
function world (hollow) {
  const cells = new Map(Object.entries(hollow))
  return p => cells.get(`${p.x},${p.y},${p.z}`) ?? block('stone')
}

test('a small pocket closed on every side and below holds the drip', () => {
  const read = world({ '0,10,0': block('water', { liquid_depth: 1 }), '0,10,-1': block('water', { liquid_depth: 8 }) })
  assert.equal(sealedPocket(read, { x: 0, y: 10, z: 0 }), true)
  assert.equal(sealedPocket(world({ '0,10,0': block('air') }), { x: 0, y: 10, z: 0 }), true)
})

test('a pocket that opens, runs on, or is not received is not sealed; solid ground is no pocket', () => {
  const unknown = p => p.x === 1 && p.y === 10 && p.z === 0 ? { known: false } : p.x === 0 && p.y === 10 && p.z === 0 ? block('air') : block('stone')
  assert.equal(sealedPocket(unknown, { x: 0, y: 10, z: 0 }), false)
  const long = {}; for (let x = 0; x < 12; x++) long[`${x},10,0`] = block('air')
  assert.equal(sealedPocket(world(long), { x: 0, y: 10, z: 0 }), false, 'a run of twelve cells is a tunnel')
  const shaft = {}; for (let y = 10; y > -5; y--) shaft[`0,${y},0`] = block('air')
  assert.equal(sealedPocket(world(shaft), { x: 0, y: 10, z: 0 }), false, 'a hole that goes on down')
  assert.equal(sealedPocket(world({}), { x: 0, y: 10, z: 0 }), false)
  const chest = world({ '0,10,0': block('air'), '1,10,0': { known: true, name: 'minecraft:chest', boundingBox: 'block', properties: {}, extra: [] } })
  assert.equal(sealedPocket(chest, { x: 0, y: 10, z: 0 }), false, 'only solid blocks close it')
})
