'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { packRoom, crowded } = require('../src/modes/dragon-pack-room')

// Real Realm 2026-11-19 03:09 JST: the 36 slots under the expedition.
function liveInventory () {
  const names = [...Array(9).fill(['minecraft:cobblestone', 64]), ...Array(3).fill(['minecraft:cobbled_deepslate', 64]), ['minecraft:diorite', 64], ['minecraft:granite', 64], ['minecraft:andesite', 34], ['minecraft:dirt', 26], ['minecraft:leaf_litter', 64],
    ['minecraft:iron_pickaxe', 1], ['minecraft:stone_pickaxe', 1], ['minecraft:wooden_pickaxe', 1], ['minecraft:stone_sword', 1], ['minecraft:wooden_sword', 1], ['minecraft:wooden_sword', 1], ['minecraft:crafting_table', 1],
    ['minecraft:chest', 3], ['minecraft:beef', 1], ['minecraft:rotten_flesh', 5], ['minecraft:raw_gold', 2], ['minecraft:torch', 1], ['minecraft:white_wool', 3], ['minecraft:light_gray_wool', 1], ['minecraft:feather', 6], ['minecraft:leather', 1],
    ['minecraft:oak_planks', 3], ['minecraft:stick', 2], ['minecraft:oak_sapling', 2]]
  return { known: true, items: names.map(([name, count], slot) => ({ slot, name, count, ...(/pickaxe|sword/.test(name) ? { maxDurability: 100, durabilityUsed: 10 } : {}) })) }
}

function harness (inventory = liveInventory()) {
  const shared = {}, logs = [], dropped = []
  let feet = { x: 0.5, y: 64, z: 0.5 }
  const cells = () => new Map([['a', { x: 4, y: 64, z: 0 }]])
  const run = (extra = {}) => packRoom({
    shared, getInventory: () => inventory, getFeet: () => feet, cells, log: line => logs.push(line),
    walk: async target => { feet = { ...target }; return true },
    drop: async (slot, count) => { dropped.push(slot); inventory = { ...inventory, items: inventory.items.filter(item => item.slot !== slot) }; return { phase: 'completed', count } },
    ...extra
  })
  return { shared, logs, dropped, run, inventory: () => inventory }
}

test('36 full slots under the expedition: the rubble is thrown, the reserve and the arrow materials stay', async () => {
  const h = harness()
  assert.equal(liveInventory().items.length, 36)
  const out = await h.run()
  assert.equal(out?.phase, 'waiting')
  const left = h.inventory().items
  const count = name => left.filter(item => item.name === name).reduce((sum, item) => sum + item.count, 0)
  assert.equal(count('minecraft:cobblestone'), 128, 'two stacks of cobblestone stay')
  assert.equal(count('minecraft:cobbled_deepslate'), 0)
  assert.equal(count('minecraft:diorite'), 0)
  assert.equal(count('minecraft:feather'), 6, 'feathers stay for arrows')
  assert.equal(count('minecraft:beef'), 1)
  assert.equal(count('minecraft:chest'), 3)
  assert.equal(count('minecraft:iron_pickaxe'), 1)
  assert.ok(left.length <= 22, `slots left ${left.length}`)
  assert.ok(h.logs.some(line => /いらない物を \d+ 枠捨てました/.test(line)))
})

test('fewer than 35 slots: nothing is thrown', async () => {
  const inventory = liveInventory(); inventory.items = inventory.items.slice(0, 34)
  const h = harness(inventory)
  assert.equal(crowded(inventory), false)
  assert.equal(await h.run(), null)
  assert.equal(h.dropped.length, 0)
})

test('an unreceived inventory is not read as full', async () => {
  const h = harness({ known: false, items: [] })
  assert.equal(await h.run(), null)
  assert.equal(await harness(null).run(), null)
})

test('nothing to throw: one line, then a minute of rest, and the step goes on', async () => {
  const inventory = { known: true, items: Array.from({ length: 36 }, (_, slot) => ({ slot, name: 'minecraft:diamond', count: 1 })) }
  const h = harness(inventory)
  let clock = 1000
  assert.equal(await h.run({ now: () => clock }), null)
  assert.equal(await h.run({ now: () => clock + 5000 }), null)
  assert.equal(h.logs.length, 1)
  assert.equal(await h.run({ now: () => clock + 61000 }), null)
  assert.equal(h.logs.length, 2)
  assert.equal(h.dropped.length, 0)
})

// Live 2026-12-01 04:51-05:03 JST: 36 slots of building materials, tools and odds and ends, nothing "junk"; a stone
// pickaxe had no slot to be crafted into and the table was set down and taken up 135 times.
test('a bag with every slot taken and nothing to throw gives up one stack of leftovers, the smallest; never a material', async () => {
  const names = ['armadillo_scute', 'arrow', 'birch_boat', 'birch_planks', 'brown_wool', 'bucket', 'coarse_dirt', 'cobblestone', 'cobblestone', 'cobblestone', 'cobblestone', 'cobblestone', 'cobblestone_slab', 'cobblestone_slab', 'cobblestone_slab', 'cobblestone_slab', 'cobblestone_wall', 'cooked_chicken', 'cooked_mutton', 'crafting_table', 'dirt', 'flint', 'furnace', 'iron_door', 'iron_ingot', 'leather_leggings', 'oak_log', 'oak_planks', 'oak_sapling', 'stick', 'stone_button', 'stone_pickaxe', 'stone_stairs', 'stone_sword', 'torch', 'white_wool']
  const counts = { armadillo_scute: 2, arrow: 2, coarse_dirt: 2, leather_leggings: 1, brown_wool: 3, white_wool: 1, cobblestone: 60, dirt: 13 }
  const inventory = { known: true, items: names.map((name, slot) => ({ slot, name: 'minecraft:' + name, count: counts[name] ?? 5 })) }
  const h = harness(inventory)
  const out = await h.run({ keep: { cobblestone: 308, cobblestone_slab: 187 } })
  assert.match(out.reason, /1 枠捨てました/)
  assert.deepEqual(h.dropped.map(slot => names[slot]), ['leather_leggings'], h.logs.join('\n'))
  const partly = harness({ known: true, items: inventory.items.slice(0, 35) })
  assert.equal(await partly.run({ keep: { cobblestone: 308, cobblestone_slab: 187 } }), null, 'with a slot free nothing more goes')
  assert.deepEqual(partly.dropped, [])
})

// Live 2026-12-08 22:49 JST in the Nether: 36/36 slots, basalt 113, netherrack 32, blackstone 2; the fortress tunnel
// could dig nothing.
test('a Nether bag full of basalt and netherrack throws them, never the kit', async () => {
  const names = [['minecraft:basalt', 64], ['minecraft:basalt', 49], ['minecraft:netherrack', 32], ['minecraft:blackstone', 2], ['minecraft:cobblestone', 64], ['minecraft:cobblestone', 4], ['minecraft:magma_cream', 64], ['minecraft:magma_cream', 3], ['minecraft:dirt', 36],
    ['minecraft:torch', 9], ['minecraft:iron_ingot', 6], ['minecraft:cooked_mutton', 6], ['minecraft:feather', 5], ['minecraft:rotten_flesh', 3], ['minecraft:obsidian', 2], ['minecraft:glass_bottle', 2], ['minecraft:cooked_beef', 2], ['minecraft:stick', 2], ['minecraft:leather', 2],
    ['minecraft:iron_pickaxe', 1], ['minecraft:diamond_pickaxe', 1], ['minecraft:iron_sword', 1], ['minecraft:bow', 1], ['minecraft:iron_helmet', 1], ['minecraft:iron_chestplate', 1], ['minecraft:iron_boots', 1], ['minecraft:bucket', 1], ['minecraft:water_bucket', 1],
    ['minecraft:ladder', 1], ['minecraft:oak_log', 1], ['minecraft:crafting_table', 1], ['minecraft:fishing_rod', 1], ['minecraft:flint_and_steel', 1], ['minecraft:lead', 1], ['minecraft:cooked_chicken', 1], ['minecraft:beef', 1]]
  const h = harness({ known: true, items: names.map(([name, count], slot) => ({ slot, name, count, ...(/pickaxe|sword/.test(name) ? { maxDurability: 250, durabilityUsed: 10 } : {}) })) })
  const out = await h.run()
  assert.equal(out?.phase, 'waiting')
  const left = h.inventory().items.map(item => item.name)
  for (const gone of ['minecraft:basalt', 'minecraft:netherrack', 'minecraft:blackstone']) assert.ok(!left.includes(gone), gone)
  for (const kept of ['minecraft:diamond_pickaxe', 'minecraft:iron_pickaxe', 'minecraft:water_bucket', 'minecraft:feather', 'minecraft:cooked_mutton', 'minecraft:obsidian']) assert.ok(left.includes(kept), kept)
})
