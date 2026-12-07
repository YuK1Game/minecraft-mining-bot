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

test('the worn armour carries the inspected durability of the same piece', () => {
  const { wornWithWear } = require('../src/modes/worn-armor')
  const armor = { known: true, worn: [{ piece: 'helmet', name: 'minecraft:iron_helmet' }, { piece: 'chestplate', name: 'minecraft:iron_chestplate' }, { piece: 'leggings', name: null }, { piece: 'boots', name: 'minecraft:iron_boots' }] }
  const inspected = { slots: [
    { piece: 'helmet', name: 'minecraft:iron_helmet', durabilityKnown: true, durabilityRemaining: 112, maxDurability: 165 },
    { piece: 'chestplate', name: 'minecraft:iron_chestplate', durabilityKnown: true, durabilityRemaining: 13, maxDurability: 240 },
    { piece: 'leggings', name: null },
    { piece: 'boots', name: 'minecraft:golden_boots', durabilityKnown: true, durabilityRemaining: 5, maxDurability: 91 }] }
  const out = wornWithWear(armor, inspected)
  assert.equal(out.worn[1].durabilityRemaining, 13)
  assert.equal(out.worn[3].durabilityKnown, undefined, 'a different piece in the slot is not read')
  assert.deepEqual(armorWanted(out.worn.filter(p => p.name), []), ['iron_chestplate', 1])
})
