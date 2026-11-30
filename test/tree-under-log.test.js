'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { under } = require('../src/modes/dragon-tree')

// Live 2026-11-30 22:07 JST: oak logs at (15325, 74, 11537) and (15325, 78, 11537), air between them, leaves round
// the upper one. From beside the foot the leaves stood in the line of sight; the place to cut it from is on the lower log.
const world = cells => (x, y, z) => { const name = cells[`${x},${y},${z}`]; return { known: true, name: `minecraft:${name ?? 'air'}`, boundingBox: name ? 'block' : 'empty', extra: [] } }

test('an overhead log with the trunk under it gone is cut from the lower log right under it', () => {
  const getBlock = world({ '0,73,0': 'coarse_dirt', '0,74,0': 'oak_log', '0,78,0': 'oak_log', '1,77,0': 'oak_leaves', '-1,77,0': 'oak_leaves', '0,77,1': 'oak_leaves', '0,77,-1': 'oak_leaves' })
  assert.deepEqual(under(getBlock, { x: 0, y: 78, z: 0 }), { x: 0.5, y: 75, z: 0.5 })
})

test('a log with its own trunk right under it, or with nothing to stand on within reach, has no such place', () => {
  assert.equal(under(world({ '0,77,0': 'oak_log', '0,78,0': 'oak_log' }), { x: 0, y: 78, z: 0 }), null)
  assert.equal(under(world({ '0,78,0': 'oak_log' }), { x: 0, y: 78, z: 0 }), null)
})
