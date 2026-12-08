'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createHousePorts } = require('../src/modes/house/house-ports')
const { houseDoc, loadHouseSync } = require('../src/modes/house/house-build')
const { earlyObjective } = require('../src/modes/dragon-early')
const { houseDuty } = require('../src/modes/house/house-repair')
const origin = { x: 30, y: 64, z: 10, blueprint: 'waterguard-storage-rooftop', rotation: 90 }

test('automatic base keeps its identity, operational status and old protected home through disk serialization', () => {
  const house = { origin, done: false, spawn: true, operational: true, protectedOrigins: [{ x: 0, y: 64, z: 0 }] }
  const restored = loadHouseSync('unused', { io: { readFileSync: () => JSON.stringify(houseDoc(house)) } })
  assert.deepEqual(restored, house)
  assert.equal(houseDuty(restored), null, 'an operational partial base must let branch mining continue')
})

test('production auto-build owns initial construction instead of handing back to the 7x7 controller', () => {
  const inventory = { known: true, items: [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 80 }] }
  const next = earlyObjective({ inventory, memory: {}, house: null, waterguardAutoBuild: true })
  assert.equal(next.id, 'base')
  assert.equal(next.legacy, false)
  assert.equal(earlyObjective({ inventory, memory: {}, house: null }).legacy, true, 'legacy adapter remains compatible')
})

test('house ports carry exact Bedrock geometry and two-cell receipt expectations to the actual interaction', async () => {
  let sent
  const inventory = { known: true, items: [{ slot: 1, name: 'minecraft:iron_door', count: 2 }] }
  const ports = createHousePorts({ getInventory: () => inventory, getBlock: () => null,
    operations: { interactions: { previewHouseBlock: () => ({ ready: true }), placeHouseBlock: async options => { sent = options } } } })
  const plan = { position: { x: 0, y: 65, z: 0 }, clicked: { x: 0, y: 64, z: 0 }, face: 1, clickX: 0.2, clickZ: 0.8,
    expectedProperties: { upper_block_bit: 0, door_hinge_bit: 1 }, extraCells: [{ position: { x: 0, y: 66, z: 0 }, expectedProperties: { upper_block_bit: 1 } }], allowWaterloggedSupport: true }
  assert.equal(await ports.place('minecraft:iron_door', plan), true)
  for (const name of ['expectedProperties', 'extraCells', 'allowWaterloggedSupport', 'clickX', 'clickZ']) assert.deepEqual(sent[name], plan[name], name)
})

test('waterguard interaction wrapper selects an empty hand and never retries an ambiguous sent click', async () => {
  let calls = 0, selected
  const inventory = { known: true, items: [{ slot: 0, name: 'minecraft:cobblestone', count: 40 }] }
  const ports = createHousePorts({ getInventory: () => inventory, getBlock: () => null,
    operations: { interactions: { previewWaterguardUse: () => ({ ready: true }), useWaterguardBlock: async options => {
      calls++; selected = options.slot
      throw Object.assign(Error('確認しています'), { details: { interactionFailure: { notSent: false, transactionQueued: true, wireSent: true } } })
    } } } })
  assert.equal(await ports.useBlock({ action: 'toggle', position: { x: 0, y: 65, z: 0 }, open: true }), false)
  assert.equal(selected, 1)
  assert.equal(calls, 1)
  assert.equal(ports.interactionRetrySafe(), false)
})

// Live 2026-12-08 14:49-14:55 JST: the last stone pickaxe used up, the hotbar full of blocks and food, and the outer
// door's button never pressed (「ボタンを押せません」 24 times). A stick or an ingot in hand presses it.
test('a full hotbar with no tool presses a button with an item that places nothing', async () => {
  let selected
  const items = Array.from({ length: 9 }, (_, slot) => ({ slot, name: slot === 6 ? 'minecraft:stick' : 'minecraft:cobblestone', count: 30 }))
  const ports = createHousePorts({ getInventory: () => ({ known: true, items }), getBlock: () => null,
    operations: { interactions: { previewWaterguardUse: () => ({ ready: true }), useWaterguardBlock: async options => { selected = options.slot } } } })
  assert.equal(await ports.useBlock({ action: 'toggle', position: { x: 0, y: 65, z: 0 }, open: true }), true)
  assert.equal(selected, 6)
  const { INERT, TOOLS } = require('../src/actions/waterguard-use')
  for (const name of ['stick', 'iron_ingot', 'coal']) assert.ok(INERT.test('minecraft:' + name), name)
  for (const name of ['cobblestone', 'torch', 'water_bucket', 'cooked_mutton', 'flint_and_steel']) assert.ok(!INERT.test('minecraft:' + name) && !TOOLS.test('minecraft:' + name), name)
})
