'use strict'

// The base's upgrade made its bucket of the three iron mined for the expedition's iron pickaxe (live 2026-12-25
// 06:31-06:38 JST: raw_iron 1 + iron_ingot 2, then a bucket and no iron, and 「iron_pickaxe 0/1 ← iron_ingot 0/3 ←
// raw_iron 0/3」 again). The iron the diamond kit still lacks (pickaxe; shield and iron armour under the diamond-first
// order) is held back from the base until the kit is made.
const test = require('node:test')
const assert = require('node:assert/strict')
const { planWaterguardSupply: plan, ensureWaterguardMaterial: ensure, supplyView } = require('../src/modes/house/waterguard-supply')
const { kitIron, kitNeed } = require('../src/modes/house/kit-iron')

const ARMOUR = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']
function fixture (rows, { worn = [], offhand = null, diamondFirst = true } = {}) {
  const inventory = { known: true, items: rows.map((row, slot) => ({ slot, ...row, name: 'minecraft:' + row.name })) }, calls = []
  const armour = { known: true, worn: worn.map(name => ({ name: 'minecraft:' + name, count: 1 })), offhand: offhand ? { name: 'minecraft:' + offhand, count: 1 } : null }
  const ctx = {
    shared: { playerDiamondFirst: diamondFirst }, memory: { early: {} }, runtime: { armor: () => armour },
    getInventory: () => inventory, getBlock: () => ({ known: true, name: 'minecraft:chest' }), getFeet: () => ({ x: 0, y: 1, z: 0 }), cancelled: () => false,
    house: { craft: async (...args) => { calls.push(['craft', ...args]); return true }, smelt: async (...args) => { calls.push(['smelt', ...args]); return 0 }, smeltNeed: () => null, why: () => null },
    supplies: { station: async name => { calls.push(['station', name]); return { x: 1, y: 1, z: 1 } }, acquire: async (...args) => { calls.push(['acquire', ...args]); return { done: false } } }
  }
  return { ctx, inventory, calls }
}
const water = { kind: 'waterlog', item: 'water_bucket', origin: { x: 0, y: 0, z: 0 } }
const doors = { kind: 'place', item: 'iron_door', origin: { x: 0, y: 0, z: 0 } }
const bucketCraft = { kind: 'craft', output: 'minecraft:bucket', times: 1, yield: 1, table: true }
const stonePick = { name: 'stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 112 }

test('the live bag: the pickaxe iron is not the bucket, nor smelted for it', async () => {
  const f = fixture([stonePick, { name: 'raw_iron', count: 1 }, { name: 'iron_ingot', count: 2 }])
  const view = supplyView(f.ctx)
  assert.equal(view.free('iron_ingot'), 0)
  assert.equal(view.free('raw_iron'), 0)
  assert.notDeepEqual(plan(f.ctx, water).operation, bucketCraft)
  await ensure(f.ctx, water, { allowGather: false })
  assert.equal(f.calls.some(([kind, output]) => kind === 'craft' && output === 'minecraft:bucket'), false)
  // A smelt may be tried, but only with no raw iron the base may use.
  for (const call of f.calls.filter(([kind]) => kind === 'smelt')) assert.equal(call.at(-1)?.materialLimits?.['minecraft:raw_iron'] ?? 0, 0)
  // Smelted by the expedition, the three ingots stay the pickaxe's.
  const smelted = fixture([stonePick, { name: 'iron_ingot', count: 3 }])
  assert.equal(supplyView(smelted.ctx).free('iron_ingot'), 0)
  assert.notDeepEqual(plan(smelted.ctx, water).operation, bucketCraft)
})

test('after the pickaxe the shield\'s and the armour\'s iron are not the iron doors', () => {
  const f = fixture([{ name: 'iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 240 }, { name: 'iron_ingot', count: 6 }])
  assert.equal(supplyView(f.ctx).free('iron_ingot'), 0)
  assert.notEqual(plan(f.ctx, doors, { amount: 2 }).operation?.output, 'minecraft:iron_door')
  // Iron over the kit's 25 is the base's.
  const plenty = fixture([{ name: 'iron_pickaxe', count: 1 }, { name: 'iron_ingot', count: 31 }])
  assert.equal(supplyView(plenty.ctx).free('iron_ingot'), 6)
  assert.equal(plan(plenty.ctx, doors, { amount: 2 }).operation?.output, 'minecraft:iron_door')
})

test('with the kit made the base makes its bucket and doors as before', () => {
  const kit = { worn: ARMOUR, offhand: 'shield' }
  for (const pick of ['iron_pickaxe', 'diamond_pickaxe']) {
    const f = fixture([{ name: pick, count: 1, durabilityKnown: true, durabilityRemaining: 40 }, { name: 'iron_ingot', count: 3 }], kit)
    assert.equal(supplyView(f.ctx).free('iron_ingot'), 3, pick)
    assert.deepEqual(plan(f.ctx, water).operation, bucketCraft, pick)
  }
  // Without the diamond-first order only the pickaxe is the kit's (dragon-early.js: `armoured` is then true).
  const plain = fixture([{ name: 'iron_pickaxe', count: 1 }, { name: 'iron_ingot', count: 6 }], { diamondFirst: false })
  assert.equal(supplyView(plain.ctx).free('iron_ingot'), 6)
  assert.equal(plan(plain.ctx, doors, { amount: 2 }).operation?.output, 'minecraft:iron_door')
})

test('the kit\'s iron is counted from the bag and what is worn', () => {
  assert.equal(kitNeed({ items: [] }, { diamondFirst: true }), 3 + 1 + 5 + 8 + 7 + 4)
  assert.equal(kitNeed({ items: [] }, { diamondFirst: false }), 3)
  const worn = { known: true, worn: [{ name: 'minecraft:iron_helmet', count: 1 }], offhand: { name: 'minecraft:shield', count: 1 } }
  assert.equal(kitNeed({ items: [{ name: 'minecraft:diamond_chestplate', count: 1 }] }, { worn, diamondFirst: true }), 3 + 7 + 4)
  // A worn-out pickaxe or piece is not the kit's; one whose durability is not received yet is.
  assert.equal(kitNeed({ items: [{ name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 0 }] }), 3)
  assert.equal(kitNeed({ items: [{ name: 'minecraft:iron_pickaxe', count: 1 }] }), 0)
  assert.equal(kitNeed({ items: [{ name: 'minecraft:iron_pickaxe', count: 1 }, { name: 'minecraft:iron_boots', count: 1, durabilityKnown: true, durabilityRemaining: 0 }] }, { worn: { known: true, worn: [], offhand: null }, diamondFirst: true }), 1 + 5 + 8 + 7 + 4)
  // The ingots first, then the raw iron, as far as they are carried.
  assert.deepEqual(kitIron({ items: [{ name: 'minecraft:iron_ingot', count: 1 }, { name: 'minecraft:raw_iron', count: 5 }] }), { iron_ingot: 1, raw_iron: 2 })
  assert.deepEqual(kitIron({ items: [{ name: 'minecraft:iron_ingot', count: 7 }] }), { iron_ingot: 3, raw_iron: 0 })
  assert.deepEqual(kitIron({ items: [{ name: 'minecraft:iron_pickaxe', count: 1 }, { name: 'minecraft:iron_ingot', count: 7 }] }), {})
})

test('an open upgrade and an unfinished starter still hold nothing back: closing the walls comes first', () => {
  const open = fixture([{ name: 'iron_ingot', count: 6 }])
  open.ctx.memory.early.waterguard = { starter: { ready: true, upgrade: { started: true, completed: false } } }
  assert.equal(supplyView(open.ctx).free('iron_ingot'), 6)
  const starter = fixture([{ name: 'iron_ingot', count: 3 }])
  starter.ctx.memory.early.waterguard = { starter: { ready: false, upgrade: { started: false } } }
  assert.equal(supplyView(starter.ctx).free('iron_ingot'), 3)
  // The upgrade not begun (the live state: bucket 1 and cobblestone 308 kept for it) holds the kit's iron.
  const closed = fixture([{ name: 'iron_ingot', count: 3 }])
  closed.ctx.memory.early.waterguard = { starter: { ready: true, upgrade: { started: false, completed: false, keep: { bucket: 1, cobblestone: 308 } } } }
  assert.equal(supplyView(closed.ctx).free('iron_ingot'), 0)
})
