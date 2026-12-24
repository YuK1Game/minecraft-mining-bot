'use strict'

// The base's upgrade made its bucket of the three iron mined for the expedition's iron pickaxe (live 2026-12-25
// 06:31-06:38 JST: raw_iron 1 + iron_ingot 2, then a bucket and no iron, and 「iron_pickaxe 0/1 ← iron_ingot 0/3 ←
// raw_iron 0/3」 again). Until an iron or better pickaxe is carried, three iron are held back from the base.
const test = require('node:test')
const assert = require('node:assert/strict')
const { planWaterguardSupply: plan, ensureWaterguardMaterial: ensure, supplyView } = require('../src/modes/house/waterguard-supply')
const { pickaxeIron } = require('../src/modes/house/pickaxe-iron')

function fixture (rows) {
  const inventory = { known: true, items: rows.map((row, slot) => ({ slot, ...row, name: 'minecraft:' + row.name })) }, calls = []
  const ctx = {
    shared: {}, memory: { early: {} }, getInventory: () => inventory, getBlock: () => ({ known: true, name: 'minecraft:chest' }), getFeet: () => ({ x: 0, y: 1, z: 0 }), cancelled: () => false,
    house: { craft: async (...args) => { calls.push(['craft', ...args]); return true }, smelt: async (...args) => { calls.push(['smelt', ...args]); return 0 }, smeltNeed: () => null, why: () => null },
    supplies: { station: async name => { calls.push(['station', name]); return { x: 1, y: 1, z: 1 } }, acquire: async (...args) => { calls.push(['acquire', ...args]); return { done: false } } }
  }
  return { ctx, inventory, calls }
}
const water = { kind: 'waterlog', item: 'water_bucket', origin: { x: 0, y: 0, z: 0 } }
const bucketCraft = { kind: 'craft', output: 'minecraft:bucket', times: 1, yield: 1, table: true }

test('the live bag: the pickaxe iron is not the bucket, nor smelted for it', async () => {
  const f = fixture([{ name: 'stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 112 }, { name: 'raw_iron', count: 1 }, { name: 'iron_ingot', count: 2 }])
  const view = supplyView(f.ctx)
  assert.equal(view.free('iron_ingot'), 0)
  assert.equal(view.free('raw_iron'), 0)
  assert.notDeepEqual(plan(f.ctx, water).operation, bucketCraft)
  await ensure(f.ctx, water, { allowGather: false })
  assert.equal(f.calls.some(([kind, output]) => kind === 'craft' && output === 'minecraft:bucket'), false)
  // A smelt may be tried, but only with no raw iron the base may use.
  for (const call of f.calls.filter(([kind]) => kind === 'smelt')) assert.equal(call.at(-1)?.materialLimits?.['minecraft:raw_iron'] ?? 0, 0)
  // Smelted by the expedition, the three ingots stay the pickaxe's.
  const smelted = fixture([{ name: 'iron_ingot', count: 3 }])
  assert.equal(supplyView(smelted.ctx).free('iron_ingot'), 0)
  assert.notDeepEqual(plan(smelted.ctx, water).operation, bucketCraft)
})

test('with an iron or diamond pickaxe carried the base makes its bucket as before', () => {
  for (const pick of ['iron_pickaxe', 'diamond_pickaxe']) {
    const f = fixture([{ name: pick, count: 1, durabilityKnown: true, durabilityRemaining: 40 }, { name: 'iron_ingot', count: 3 }])
    assert.equal(supplyView(f.ctx).free('iron_ingot'), 3, pick)
    assert.deepEqual(plan(f.ctx, water).operation, bucketCraft, pick)
  }
  // A pickaxe whose durability is not received yet is carried and counts.
  assert.deepEqual(pickaxeIron({ items: [{ name: 'minecraft:iron_pickaxe', count: 1 }, { name: 'minecraft:iron_ingot', count: 3 }] }), {})
})

test('a worn-out iron pickaxe holds the iron back; iron over the three is the base\'s', () => {
  const spent = fixture([{ name: 'iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 0 }, { name: 'iron_ingot', count: 3 }])
  assert.equal(supplyView(spent.ctx).free('iron_ingot'), 0)
  const plenty = fixture([{ name: 'iron_ingot', count: 6 }])
  assert.equal(supplyView(plenty.ctx).free('iron_ingot'), 3)
  assert.deepEqual(plan(plenty.ctx, water).operation, bucketCraft)
  // The ingots first, the raw iron for the rest: three iron in all.
  assert.deepEqual(pickaxeIron({ items: [{ name: 'minecraft:iron_ingot', count: 1 }, { name: 'minecraft:raw_iron', count: 5 }] }), { iron_ingot: 1, raw_iron: 2 })
  assert.deepEqual(pickaxeIron({ items: [{ name: 'minecraft:iron_ingot', count: 7 }] }), { iron_ingot: 3, raw_iron: 0 })
  const mixed = fixture([{ name: 'iron_ingot', count: 1 }, { name: 'raw_iron', count: 5 }])
  assert.equal(supplyView(mixed.ctx).free('raw_iron'), 3)
  assert.equal(supplyView(mixed.ctx).free('iron_ingot'), 0)
})

test('an open upgrade and an unfinished starter still hold nothing back: closing the walls comes first', () => {
  const open = fixture([{ name: 'iron_ingot', count: 6 }])
  open.ctx.memory.early.waterguard = { starter: { ready: true, upgrade: { started: true, completed: false } } }
  assert.equal(supplyView(open.ctx).free('iron_ingot'), 6)
  const starter = fixture([{ name: 'iron_ingot', count: 3 }])
  starter.ctx.memory.early.waterguard = { starter: { ready: false, upgrade: { started: false } } }
  assert.equal(supplyView(starter.ctx).free('iron_ingot'), 3)
  // The upgrade not begun (the live state: bucket 1 and cobblestone 308 kept for it) holds the pickaxe's iron.
  const closed = fixture([{ name: 'iron_ingot', count: 3 }])
  closed.ctx.memory.early.waterguard = { starter: { ready: true, upgrade: { started: false, completed: false, keep: { bucket: 1, cobblestone: 308 } } } }
  assert.equal(supplyView(closed.ctx).free('iron_ingot'), 0)
})
