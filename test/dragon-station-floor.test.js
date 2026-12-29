'use strict'

// A crafting table or furnace is set down on leaves, logs and the nether's rock too (src/actions/station-floor.js,
// used by the placement's plan in src/actions/interactions.js).
// Live 2026-12-09 23:34-23:38 JST: the overworld gate (15462, 72, 11654) stands in an oak's crown. Back from the nether
// for pickaxes, every cell round it has leaves or obsidian under it: 「作業台を置ける場所がありません（空いたマス 7・掘れる壁
// 0・設置先の下に安全な通常の地面ブロックが必要です。）」, and the kit stood on 「golden_boots 0/1 ← gold_ingot 0/4」.
// Real here: the placement's preview (createInteractions). Stand-ins: the world, the inventory.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createInteractions } = require('../src/actions/interactions')
const { stationFloorOk } = require('../src/actions/station-floor')

const extra = { has_nbt: 'false', can_place_on: [], can_destroy: [] }
const emptyItem = () => ({ network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra })

function fixture () {
  const state = { phase: 'spawned', gameMode: 'survival', runtimeEntityId: '41', dimension: 'overworld', health: 20, position: { x: 0.5, y: 66.62, z: 0.5 }, selectedSlot: 0, inventory: { known: true } }
  const raw = new Map(Array.from({ length: 36 }, (_, index) => [index, emptyItem()]))
  const names = new Map([[777, 'minecraft:crafting_table'], [778, 'minecraft:furnace'], [779, 'minecraft:cobblestone'], [780, 'minecraft:chest']])
  for (const [slot, id] of [[0, 777], [1, 778], [2, 779], [3, 780]]) raw.set(slot, { network_id: id, count: 1, metadata: 0, has_stack_id: true, stack_id: 90 + slot, block_runtime_id: 300 + slot, extra })
  const blocks = new Map()
  const setBlock = (p, name, box = 'block') => blocks.set(`${p.x},${p.y},${p.z}`, { known: true, name: `minecraft:${name}`, runtimeId: 20, boundingBox: box, extra: [] })
  const world = { getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? { known: true, name: 'minecraft:air', runtimeId: 0, boundingBox: 'empty', extra: [] } }
  const crafting = { rawItem: slot => structuredClone(raw.get(slot)), snapshot: () => ({ authority: true, inventoryKnown: true, inventory: [...raw].filter(([, item]) => item.count).map(([slot, item]) => ({ slot, name: names.get(item.network_id) ?? null, count: item.count, stackId: item.stack_id })) }), applyPacket () {} }
  const input = { stats: () => ({ running: false, target: null }), lookAt () {}, start () {}, stop () {}, sendTransaction () {} }
  const interactions = createInteractions({ client: { queue () {} }, getState: () => state, world, crafting, getInput: () => input, onInventory () {}, onUncertain () {}, timeoutMs: 1000 })
  return { interactions, setBlock, target: { x: 1, y: 65, z: 0 }, floor: { x: 1, y: 64, z: 0 } }
}

test('a crafting table and a furnace go on leaves, logs, obsidian and the nether\'s rock; other blocks keep the ordinary ground', () => {
  const f = fixture()
  const ready = slot => f.interactions.previewPlace({ position: f.target, slot }).ready
  for (const name of ['oak_leaves', 'azalea_leaves_flowered', 'oak_log', 'obsidian', 'netherrack', 'basalt', 'blackstone', 'nether_brick', 'warped_nylium', 'polished_blackstone_bricks', 'cracked_polished_blackstone_bricks', 'gilded_blackstone', 'deepslate_tiles']) {
    f.setBlock(f.floor, name)
    assert.equal(ready(0), true, 'table on ' + name)
    assert.equal(ready(1), true, 'furnace on ' + name)
    assert.equal(ready(2), false, 'cobblestone on ' + name)
    assert.equal(ready(3), false, 'chest on ' + name)
  }
  // The ordinary ground as before, for all of them.
  f.setBlock(f.floor, 'grass_block')
  for (const slot of [0, 1, 2, 3]) assert.equal(ready(slot), true)
  // Loose, wet or not a plain full block: refused for a table too.
  for (const name of ['sand', 'gravel', 'scaffolding', 'chest', 'oak_fence', 'magma', 'soul_sand', 'oak_slab']) {
    f.setBlock(f.floor, name)
    assert.equal(ready(0), false, 'table on ' + name)
  }
  f.setBlock(f.floor, 'oak_leaves', 'empty')
  assert.equal(ready(0), false, 'a floor with no body')
})

test('the floor rule by itself: only the two workstations, only received plain blocks', () => {
  const leaves = { known: true, name: 'minecraft:oak_leaves', boundingBox: 'block', extra: [] }
  assert.equal(stationFloorOk('minecraft:crafting_table', leaves), true)
  assert.equal(stationFloorOk('minecraft:torch', leaves), false)
  assert.equal(stationFloorOk('minecraft:crafting_table', { ...leaves, known: false }), false)
  assert.equal(stationFloorOk('minecraft:crafting_table', { ...leaves, extra: [{ name: 'minecraft:water' }] }), false)
  assert.equal(stationFloorOk('minecraft:crafting_table', null), false)
})

test('a pair on a dry portal-room floor passes both chest planning and the real placement preview', () => {
  const { chestCells } = require('../src/modes/player-storage')
  const feet = { x: 0.5, y: 65, z: 0.5 }
  for (const name of ['stone_bricks', 'cracked_stone_bricks', 'mossy_stone_bricks', 'stonebrick']) {
    const f = fixture()
    const floor = { known: true, name: 'minecraft:' + name, boundingBox: 'block', runtimeId: 20, extra: [] }
    const at = support => (x, y, z) => y === 64 ? support : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
    const pair = chestCells(at(floor), feet)
    assert.equal(pair.length, 2, name)
    for (const p of pair) {
      f.setBlock({ ...p, y: p.y - 1 }, name)
      assert.ok(f.interactions.previewPlace({ position: p, slot: 3, alignFacing: true }).ready, name)
    }
    f.setBlock(f.floor, name)
    for (const slot of [0, 1, 2]) assert.ok(f.interactions.previewPlace({ position: f.target, slot }).ready, name)
    for (const issue of [{ known: false }, { extra: [{ name: 'minecraft:water' }] }, { protected: true },
      { boundingBox: 'empty' }, { name: 'minecraft:infested_stone_bricks' }, { name: 'minecraft:stone_brick_stairs' }]) {
      const invalid = { ...floor, ...issue }
      assert.deepEqual(chestCells(at(invalid), feet), [])
      assert.equal(stationFloorOk('minecraft:chest', invalid), false)
    }
  }
})
