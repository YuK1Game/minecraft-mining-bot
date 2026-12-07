'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { armorWanted } = require('../src/modes/dragon-nether-armor')

const piece = (name, left, max) => ({ name: 'minecraft:' + name, count: 1, durabilityKnown: true, durabilityRemaining: left, maxDurability: max })

// Live 2026-12-07 19:47 JST after two nether deaths: head 118/165, chest 19/240, legs 4/225.
test('worn-out iron armour asks for a fresh piece before the nether; a fresh spare in the bag covers it', () => {
  const worn = [piece('iron_helmet', 118, 165), piece('iron_chestplate', 19, 240), piece('iron_leggings', 4, 225), piece('iron_boots', 161, 195)]
  assert.deepEqual(armorWanted(worn, []), ['iron_chestplate', 1])
  assert.deepEqual(armorWanted(worn, [piece('iron_chestplate', 240, 240)]), ['iron_leggings', 1])
  assert.equal(armorWanted(worn, [piece('iron_chestplate', 240, 240), piece('iron_leggings', 225, 225)]), null)
  assert.deepEqual(armorWanted([], []), ['iron_helmet', 1])
  // Unknown durability is not a reason to make more.
  assert.equal(armorWanted([{ name: 'minecraft:iron_helmet' }, { name: 'minecraft:diamond_chestplate' }, { name: 'minecraft:iron_leggings' }], []), null)
})
