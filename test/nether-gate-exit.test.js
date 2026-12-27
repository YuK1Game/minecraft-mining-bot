'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { dropSides, exitOrder, goesOn } = require('../src/modes/nether/gate-exit')

// A ledge at y 72 (feet at 73): x 0..4, z 0..2 solid; everything west of x 0 is open air down to y 40.
const ledge = (x, y, z) => ({ known: true, boundingBox: y === 72 && x >= 0 && x <= 4 && z >= -1 && z <= 3 ? 'block' : 'empty', name: 'minecraft:netherrack' })

// Live 2026-12-09 17:32:53-17:33:12 JST: the nearest cell two blocks from the gate was the rim of a 25-block drop.
test('a cell on the rim of a drop counts its open sides, one in the middle of the ledge has none', () => {
  assert.equal(dropSides(ledge, { x: 0, y: 73, z: 1 }), 3)
  assert.equal(dropSides(ledge, { x: 2, y: 73, z: 1 }), 0)
  assert.equal(dropSides(() => ({ known: false }), { x: 2, y: 73, z: 1 }), 8, 'sides not received are open')
})

test('the corridor entrance is tried first, then the cells away from the drop, then the nearest', () => {
  const at = { x: 1, y: 73, z: 1 }
  const rim = { x: 0, y: 73, z: 1 }, mid = { x: 3, y: 73, z: 1 }, far = { x: 4, y: 73, z: 1 }
  assert.deepEqual(exitOrder(ledge, [rim, far, mid], at), [mid, far, rim].sort((a, b) => dropSides(ledge, a) - dropSides(ledge, b) || Math.abs(a.x - 1) - Math.abs(b.x - 1)))
  assert.deepEqual(exitOrder(ledge, [rim, mid], at)[0], mid, 'the nearer rim cell is not the first choice')
  assert.deepEqual(exitOrder(ledge, [mid, rim, far], at, far)[0], far, 'the entrance of the corridor comes first')
})

test('delivery chooses the way home after filtering the cliff edge', () => {
  const at = { x: 1, y: 73, z: 1 }
  const rim = { x: 0, y: 73, z: 1 }, first = { x: 2, y: 73, z: 1 }, homeward = { x: 3, y: 73, z: 1 }
  const options = [rim, first, homeward]
  assert.deepEqual(exitOrder(ledge, options, at, null, { x: 20, z: 1 }), [homeward, first, rim])
  assert.deepEqual(exitOrder(ledge, options, at, null, { x: -20, z: 1 }), [first, homeward, rim])
})

test('the gate rest is stood out only by a Bot that is going back', () => {
  assert.equal(goesOn({ sheltered: true, roundTrip: true }), true)
  assert.equal(goesOn({ sheltered: true, roundTrip: true, returning: 'supplies' }), false)
  assert.equal(goesOn({ sheltered: true }), false, 'the first trip probes and comes back')
  assert.equal(goesOn(null), false)
})
