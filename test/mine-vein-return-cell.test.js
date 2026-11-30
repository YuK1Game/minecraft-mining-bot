'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { returnCell } = require('../src/modes/mining/mine-vein-access')

// Live 2026-11-30 18:49-18:59 JST: returnTo (15330.604, 31.5, 11573.5), the feet 0.204 from it after the walk, and the
// position check of 0.2 refused on every look.
test('the pocket is left for the centre of the cell it was entered from, on the recorded height', () => {
  const cell = returnCell({ returnTo: { x: 15330.604137151344, y: 31.499999999999996, z: 11573.499999999998 } })
  assert.deepEqual(cell, { x: 15330.5, y: 31.499999999999996, z: 11573.5 })
  assert.ok(Math.hypot(15330.4 - cell.x, 11573.5 - cell.z) <= 0.2, 'where the Bot stood is within the position check of it')
})
