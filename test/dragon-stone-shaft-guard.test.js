'use strict'

// Live 2026-12-05 04:43-06:06 JST: the cobblestone gathering took the stone round the branch mine's shaft top again and
// again; the wall of rung Y73 went with it and the Bot held on the ladder at Y72. The shaft, its ladder's wall and the
// rock two round them are not a source of stone.
const test = require('node:test')
const assert = require('node:assert/strict')
const { shaftBox } = require('../src/modes/dragon-supply-gather')

const shaft = { columns: [{ x: 15360, z: 11501 }, { x: 15359, z: 11501 }, { x: 15359, z: 11500 }], ladder: { x: 15360, z: 11501, support: { x: 15361, z: 11501 } }, topY: 77, bottomY: -57 }

test('the shaft box covers the shaft, the ladder wall and two blocks round them, from below the bottom to above the top', () => {
  const box = shaftBox(shaft)
  assert.deepEqual(box, { x0: 15357, x1: 15363, z0: 11498, z1: 11503, y0: -58, y1: 79 })
})

test('no plan, or a plan without heights, protects nothing', () => {
  assert.equal(shaftBox(null), null)
  assert.equal(shaftBox({ columns: shaft.columns, ladder: shaft.ladder }), null)
})
