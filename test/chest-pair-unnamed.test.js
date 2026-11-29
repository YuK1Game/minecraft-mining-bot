'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { pairedChest } = require('../src/modes/chest-pair')

const chest = { known: true, name: 'minecraft:chest', properties: { 'minecraft:cardinal_direction': 'south' } }
const world = cells => (x, y, z) => cells.has(`${x},${y},${z}`) ? chest : { known: true, name: 'minecraft:air', properties: {} }
const full = () => Array.from({ length: 54 }, () => null)
const a = { x: 10, y: 31, z: 5 }, b = { x: 11, y: 31, z: 5 }

// Live 2026-11-30 08:23-08:51 JST: the mine's first chest pair, 54 slots read on every look, MINE_CHEST_NOT_DOUBLE.
test('two chests alone side by side are a pair when no block entity names a partner for either', () => {
  const getBlock = world(new Set(['10,31,5', '11,31,5']))
  assert.deepEqual(pairedChest(getBlock, a, full, () => null), b)
  assert.deepEqual(pairedChest(getBlock, a, full, null), b, 'as with no source at all')
})

test('a received name still decides, and a third chest beside them is never guessed at', () => {
  const pair = world(new Set(['10,31,5', '11,31,5']))
  const lying = at => at.x === 10 ? { x: 9, y: 31, z: 5 } : null
  assert.equal(pairedChest(pair, a, full, lying), null, 'a name that points elsewhere is not overruled')
  const row = world(new Set(['10,31,5', '11,31,5', '12,31,5']))
  assert.equal(pairedChest(row, a, full, () => null), null)
  const named = at => at.x === 10 ? b : at.x === 11 ? a : null
  assert.deepEqual(pairedChest(row, a, full, named), b, 'reciprocal names choose within a row')
})
