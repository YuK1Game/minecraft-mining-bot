'use strict'

// Live 2026-12-02 06:34 JST: the outer iron door stood at (15341, 79..80, 11519) facing as planned with hinge 0 where
// the plan said 1; it was not counted, and the plan asked for one more iron door with none left.
const test = require('node:test')
const assert = require('node:assert/strict')
const { propertiesFor, matchesCell } = require('../src/modes/house/waterguard-state')

const cell = part => ({ shape: 'door', item: 'iron_door', nativeItem: 'minecraft:iron_door', component: 'entry.doors', position: { x: 15341, y: part === 'upper' ? 80 : 79, z: 11519 },
  state: { part, closed_plane_side: 'east', hinge_side: 'north', open: false, powered: false } })
const live = (upper, hinge, direction = 'north') => ({ known: true, name: 'minecraft:iron_door', boundingBox: 'block', extra: [],
  properties: { door_hinge_bit: hinge, 'minecraft:cardinal_direction': direction, open_bit: 0, upper_block_bit: upper } })

test('a door is asked for by its facing and part, not by its hinge', () => {
  assert.deepEqual(propertiesFor(cell('lower'), {}), { 'minecraft:cardinal_direction': 'north', upper_block_bit: 0, open_bit: 0 })
  assert.deepEqual(propertiesFor(cell('upper'), {}), { 'minecraft:cardinal_direction': 'north', upper_block_bit: 1, open_bit: 0 })
})

test('the door the server hung on the other hinge counts; one facing another way does not', () => {
  assert.equal(matchesCell(cell('lower'), live(0, 0)), true)
  assert.equal(matchesCell(cell('upper'), live(1, 0)), true)
  assert.equal(matchesCell(cell('lower'), live(0, 1)), true)
  assert.equal(matchesCell(cell('lower'), live(0, 0, 'east')), false)
  assert.equal(matchesCell(cell('lower'), live(1, 0)), false, 'the upper half in the lower cell')
})
