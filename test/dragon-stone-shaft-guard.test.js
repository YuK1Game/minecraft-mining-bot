'use strict'

// Live 2026-12-05 04:43-06:06 JST: the cobblestone gathering took the stone round the branch mine's shaft top again and
// again; the wall of rung Y73 went with it and the Bot held on the ladder at Y72. The shaft, its ladder's wall and the
// rock two round them are not a source of stone.
const test = require('node:test')
const assert = require('node:assert/strict')
const { shaftBox, unavailable } = require('../src/modes/dragon-supply-gather')

const shaft = { columns: [{ x: 15360, z: 11501 }, { x: 15359, z: 11501 }, { x: 15359, z: 11500 }], ladder: { x: 15360, z: 11501, support: { x: 15361, z: 11501 } }, topY: 77, bottomY: -57 }

test('the shaft box covers the shaft, the ladder wall and one block round them, from below the bottom to above the top', () => {
  const box = shaftBox(shaft)
  assert.deepEqual(box, { x0: 15358, x1: 15362, z0: 11499, z1: 11502, y0: -58, y1: 79 })
})

test('no plan, or a plan without heights, protects nothing', () => {
  assert.equal(shaftBox(null), null)
  assert.equal(shaftBox({ columns: shaft.columns, ladder: shaft.ladder }), null)
})

test('archived and currently fetched shafts stay protected while another mine is active', () => {
  const stone = { known: true, name: 'minecraft:stone', boundingBox: 'block' }
  const site = x => ({ plan: { shaft: { topY: 91, bottomY: -44, columns: [{ x, z: 6 }, { x, z: 7 }],
    approach: { x: x + 0.5, y: 91, z: 8.5 } } } })
  let reads = 0, dimension = 'overworld'
  const ctx = { runtime: { raw: () => { reads++; return { dimension } } },
    memory: { early: { mine: { branch: site(12), sites: [site(50)] } } },
    shared: { mineFetch: { mine: site(74) } } }
  const skip = unavailable(ctx)
  for (const x of [12, 50, 74]) {
    assert.ok(skip(stone, { x, y: 90, z: 8 }))
    assert.ok(skip(stone, { x, y: 1, z: 6 }))
    assert.ok(!skip(stone, { x: x + 5, y: 90, z: 8 }))
  }
  assert.equal(reads, 1)
  dimension = 'nether'
  assert.ok(!unavailable(ctx)(stone, { x: 50, y: 90, z: 8 }))
})
