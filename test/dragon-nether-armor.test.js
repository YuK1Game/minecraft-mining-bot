'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { armorWanted } = require('../src/modes/dragon-nether-armor')

const piece = (name, left, max) => ({ name: 'minecraft:' + name, count: 1, durabilityKnown: true, durabilityRemaining: left, maxDurability: max })

// Live 2026-12-07 19:47 JST after two nether deaths: head 118/165, chest 19/240, legs 4/225.
test('the Nether iron budget includes uncovered body slots, a shield and an igniter, respecting fresh spares', () => {
  const { tripIronCost } = require('../src/modes/dragon-nether-armor')
  const worn = [piece('golden_helmet', 12, 77), piece('iron_chestplate', 239, 240), piece('leather_leggings', 74, 75), piece('iron_boots', 186, 195)]
  assert.equal(tripIronCost(worn, []), 5 + 7 + 2)
  assert.equal(tripIronCost(worn, [piece('iron_helmet', 155, 165)]), 7 + 2)
  assert.equal(tripIronCost([...worn, piece('shield', 335, 336)], [piece('flint_and_steel', 63, 64)]), 5 + 7)
  assert.equal(tripIronCost([], []), 22)
})

test('worn-out iron armour asks for a fresh piece before the nether; a fresh spare in the bag covers it', () => {
  const worn = [piece('iron_helmet', 118, 165), piece('iron_chestplate', 19, 240), piece('iron_leggings', 4, 225), piece('iron_boots', 161, 195)]
  assert.deepEqual(armorWanted(worn, []), ['iron_chestplate', 1])
  assert.deepEqual(armorWanted(worn, [piece('iron_chestplate', 240, 240)]), ['iron_leggings', 1])
  assert.deepEqual(armorWanted(worn, [piece('iron_chestplate', 240, 240), piece('iron_leggings', 225, 225)]), ['golden_boots', 1], 'iron boots are not the nether pair')
  assert.equal(armorWanted(worn, [piece('iron_chestplate', 240, 240), piece('iron_leggings', 225, 225), piece('golden_boots', 91, 91)]), null)
  assert.deepEqual(armorWanted([], []), ['iron_helmet', 1])
  // Unknown durability is not a reason to make more.
  assert.equal(armorWanted([{ name: 'minecraft:iron_helmet' }, { name: 'minecraft:diamond_chestplate' }, { name: 'minecraft:iron_leggings' }, { name: 'minecraft:golden_boots' }], []), null)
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

// Live 2026-12-09 03:05 JST: the nether trip went in with golden boots 4/91 and no spare.
test('worn-out gold boots ask for a fresh pair; a fresh pair in the bag covers them', () => {
  const iron = [piece('iron_helmet', 160, 165), piece('iron_chestplate', 237, 240), piece('iron_leggings', 200, 225)]
  assert.deepEqual(armorWanted([...iron, piece('golden_boots', 4, 91)], []), ['golden_boots', 1])
  assert.equal(armorWanted([...iron, piece('golden_boots', 4, 91)], [piece('golden_boots', 91, 91)]), null)
  assert.equal(armorWanted([...iron, piece('golden_boots', 80, 91)], []), null)
})

// Live 2026-12-09 12:36 JST: leggings 70/225 sent the Bot for seven iron ingots while the nether waited.
test('a piece between the two lines is replaced only from ingots already in the bag', () => {
  const ingot = (name, count) => ({ name: 'minecraft:' + name, count })
  const worn = [piece('iron_helmet', 160, 165), piece('iron_chestplate', 237, 240), piece('iron_leggings', 70, 225), piece('golden_boots', 30, 91)]
  assert.equal(armorWanted(worn, []), null, 'no trip to the mine for a piece that still holds')
  assert.equal(armorWanted(worn, [ingot('iron_ingot', 6)]), null)
  assert.deepEqual(armorWanted(worn, [ingot('iron_ingot', 7)]), ['iron_leggings', 1])
  assert.deepEqual(armorWanted(worn, [ingot('gold_ingot', 4)]), ['golden_boots', 1])
  worn[2] = piece('iron_leggings', 30, 225)
  assert.deepEqual(armorWanted(worn, []), ['iron_leggings', 1], 'below the hard line the trip is made')
  worn[2] = piece('iron_leggings', 200, 225); worn[3] = piece('golden_boots', 12, 91)
  assert.deepEqual(armorWanted(worn, []), ['golden_boots', 1])
})

test('an iron piece is made only from iron the bag and the home hold', () => {
  const { ironShort } = require('../src/modes/dragon-nether-armor')
  const bag = [{ name: 'minecraft:iron_ingot', count: 2 }, { name: 'minecraft:raw_iron', count: 1 }]
  assert.deepEqual(ironShort('iron_chestplate', [], 3), { need: 8, have: 3 }, 'live 2026-12-10 09:19 JST: three ingots at home')
  assert.deepEqual(ironShort('iron_chestplate', bag, 3), { need: 8, have: 6 })
  assert.equal(ironShort('iron_chestplate', bag, 5), null)
  assert.equal(ironShort('iron_helmet', bag, 2), null)
  assert.equal(ironShort('golden_boots', [], 0), null, 'not an iron piece')
})
