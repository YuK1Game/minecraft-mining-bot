'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { needsRefit } = require('../src/modes/stronghold/refit')
const { hungry } = require('../src/modes/dragon-heal')
const { wire } = require('../src/modes/raw-meat-keep')

test('only surplus fishing gear and pufferfish go to the chest, even after a slot change', () => {
  const { spareCatch } = require('../src/modes/stronghold/refit')
  const bag = { known: true, items: [3, 61, 25, 14].map((durabilityRemaining, slot) =>
    ({ slot, name: 'minecraft:fishing_rod', count: 1, durabilityRemaining })) }
  bag.items.push({ slot: 4, name: 'minecraft:ender_eye', count: 13 }, { slot: 5, name: 'minecraft:pufferfish', count: 2 })
  assert.deepEqual(spareCatch(bag).map(i => i.slot), [3, 0, 5])
  bag.items[3].name = 'minecraft:bow'
  assert.deepEqual(spareCatch(bag).map(i => i.slot), [0, 5])
  assert.equal(spareCatch({ ...bag, uncertain: true }), null)
})

function fixture () {
  let feet = { x: 65, y: 83, z: 8 }
  const record = { stage: 'stronghold', lastDeath: { stage: 'stronghold', at: 71 },
    stronghold: { departed: true, kitReady: true, triangulated: true, destination: { x: 2800, z: 700 } } }
  const inventory = { known: true, items: [{ name: 'minecraft:ender_eye', slot: 0, count: 13 },
    { name: 'minecraft:iron_ingot', slot: 1, count: 3 }, { name: 'minecraft:stick', slot: 2, count: 5 }] }
  const calls = []
  const raw = { dimension: 'overworld', gameRules: { keepinventory: true } }
  const ctx = { shared: { playerHouse: { origin: { x: 0, y: 77, z: 0 } } },
    runtime: { raw: () => raw, inventory: () => inventory, armor: () => ({ known: true, worn: [] }) },
    cancelled: () => false, getFeet: () => feet, getBlock: () => ({ name: 'minecraft:air', known: true, boundingBox: 'empty' }),
    hands: {}, operations: { quarry: { travelStatus: () => ({ busy: false }) } },
    travelTo: ({ destination }) => { calls.push(destination) },
    supplies: {
      acquire: async name => { calls.push(name); return { done: true, reason: 'sent' } },
      prepare: async kind => { calls.push(kind); return { done: true } }
    } }
  return { ctx, record, raw, inventory, calls, move: x => { feet = { ...feet, x } } }
}

test('home refit can bank mining byproducts while retaining combat gear, fuel and the active order', () => {
  const { ctx, record } = fixture()
  ctx.memory = { ...record, early: { mine: { branch: { request: { resource: 'raw_copper', targetHeld: 24 } } } } }
  const bag = { known: true, items: ['raw_copper', 'lapis_lazuli', 'coal', 'charcoal', 'bed', 'ender_eye', 'feather',
    'flint', 'stone_sword', 'iron_pickaxe', 'potion', 'arrow', 'granite', 'spider_eye'].map((name, slot) => ({ slot, name: 'minecraft:' + name, count: 1 })) }
  const offered = require('../src/modes/stronghold/refit').surplus(ctx, bag)
  assert.deepEqual(offered.map(i => i.name).sort(), ['minecraft:granite', 'minecraft:lapis_lazuli', 'minecraft:spider_eye'])
})

test('refitting does not interrupt a fishing batch with room to spare for a single chest delivery', async () => {
  for (const [slots, atHouse, deposits] of [[32, false, 0], [34, false, 1], [32, true, 1]]) {
    const { ctx, record, inventory } = fixture()
    ctx.memory = record
    ctx.getFeet = () => atHouse ? { x: 8, y: 78, z: 7 } : { x: -9, y: 72, z: 11 }
    inventory.items.push({ name: 'minecraft:cod', slot: 3, count: 2 }, { name: 'minecraft:spider_eye', slot: 4, count: 1 })
    while (inventory.items.length < slots) inventory.items.push({ name: 'minecraft:potion', slot: inventory.items.length, count: 1 })
    let delivered = 0
    ctx.minePorts = { storage: { depositHome: async ({ select }) => {
      const stacks = select(inventory)
      delivered += stacks.length
      inventory.items = inventory.items.filter(i => !stacks.some(s => s.slot === i.slot))
    } } }
    await createDragonStronghold(ctx).step(record)
    assert.equal(delivered, deposits)
    assert.equal(inventory.items.some(i => i.name === 'minecraft:cod'), true)
  }
})

test('stronghold departure checks the received pick and refits once per death without spending another eye', async () => {
  const { ctx, record, inventory, calls, move } = fixture()
  const trip = createDragonStronghold(ctx)
  await trip.step(record)
  await trip.step(record)
  assert.deepEqual(calls, ['iron_pickaxe', 'iron_pickaxe'])
  assert.equal(record.stronghold.refitDeath, undefined)
  inventory.items[1] = { name: 'minecraft:iron_pickaxe', slot: 1, count: 1, durabilityRemaining: 250 }
  move(120)
  await trip.step(record)
  assert.equal(record.stronghold.refitDeath, 71)
  move(65)
  await trip.step(record)
  assert.deepEqual(calls.slice(2), ['end', { x: 2800, z: 700 }])
  assert.equal(inventory.items[0].count, 13)
})

test('only a known, retained kit back near home can start a refit', () => {
  const { ctx, record, raw, inventory, move } = fixture()
  const needed = () => needsRefit(ctx, record, inventory)
  assert.equal(needed(), true)
  move(500)
  assert.equal(needed(), false)
  move(40)
  inventory.uncertain = true
  assert.equal(needed(), false)
  inventory.uncertain = false
  raw.gameRules.keepinventory = false
  assert.equal(needed(), false)
  raw.gameRules.keepinventory = true
  record.recovery = {}
  assert.equal(needed(), false)
  delete record.recovery
  record.stronghold.surface = { x: 1000, z: 2000 }
  assert.equal(needed(), false)
})

test('the first usable ingots protect an empty slot before upgrading a leather helmet', async () => {
  const { ctx, record, inventory, calls } = fixture()
  inventory.items[1].count = 9
  inventory.items.push({ name: 'minecraft:iron_pickaxe', count: 1, slot: 3 })
  ctx.runtime.raw = () => ({ dimension: 'overworld', health: 19, gameRules: { keepinventory: true } })
  ctx.runtime.armor = () => ({ known: true, worn: [{ name: 'minecraft:leather_helmet' }, { name: 'minecraft:leather_chestplate' }] })
  ctx.operations.food = { snapshot: () => ({ hunger: 19 }) }
  await createDragonStronghold(ctx).step(record)
  assert.deepEqual(calls, ['iron_leggings'])
  assert.equal(record.stronghold.refitDeath, undefined)
})

test('a full refit bag can bank fishing loot and replaced armour while keeping the only usable gear and ground stack', () => {
  const { ctx, record } = fixture()
  ctx.memory = record
  ctx.runtime.armor = () => ({ known: true, worn: [{ name: 'minecraft:iron_helmet' }] })
  const bag = { known: true, items: ['leather_helmet', 'leather_chestplate', 'dirt', 'dirt', 'name_tag', 'enchanted_book',
    'feather', 'flint', 'bow', 'bow', 'ender_eye'].map((name, slot) => ({ name: 'minecraft:' + name, slot, count: slot === 3 ? 64 : 1 })) }
  const slots = require('../src/modes/stronghold/refit').surplus(ctx, bag).map(i => i.slot)
  assert.deepEqual(slots.sort((a, b) => a - b), [0, 2, 4, 5])
})

test('only missing iron gear consumes the refit budget; banking still keeps the carried pick', () => {
  const { refitIronCost, homeCarryNeed } = require('../src/modes/dragon-supply-kit')
  const item = name => ({ name: 'minecraft:' + name, count: 1 })
  const worn = ['iron_helmet', 'leather_chestplate', 'iron_leggings', 'iron_boots', 'shield'].map(item)
  const main = ['stone_sword', 'iron_pickaxe', 'water_bucket'].map(item)
  assert.equal(refitIronCost(main, worn), 10)
  assert.equal(homeCarryNeed('iron_pickaxe', 1, main, worn), 1)
  main.push(item('iron_chestplate'), item('diamond_sword'))
  assert.equal(refitIronCost(main, worn), 0)
})

test('a second death away from home resumes a started refit after recovery, preserving furnace contents', async () => {
  const { ctx, record, inventory, move } = fixture()
  await createDragonStronghold(ctx).step(record)
  record.stronghold.ironOven = { x: 44, y: 62, z: 1, count: 19 }
  move(185)
  record.lastDeath.at++
  record.recovery = {}
  assert.equal(needsRefit(ctx, record, inventory), false)
  delete record.recovery
  assert.equal(needsRefit(ctx, record, inventory), true)
  await createDragonStronghold(ctx).step(record)
  assert.equal(record.stronghold.refitting, record.lastDeath.at)
  assert.equal(record.stronghold.ironOven.count, 19)
})

test('field meal uses edible fish, ends stock-up at regeneration and keeps the home kitchen policy elsewhere', () => {
  const { ctx, record } = fixture()
  const shared = Object.assign(ctx.shared, { dragonGoal: { key: 'stronghold' }, dragonSurfaceTrip: true, dragonFoodTrip: true,
    dragonOwnsWork: () => true, playerWanted: true, botMode: 'player' })
  let keep, hunger = 17
  const fish = { name: 'minecraft:cod', count: 2 }
  const food = ctx.operations.food = { setKeep: rule => { keep = rule }, snapshot: () => ({ hunger }),
    preview: () => keep(fish, { hunger, health: 20 }) ? { code: 'FOOD_KEPT' } : { ready: true } }
  wire(() => food, () => shared, () => [fish])
  const want = () => hungry({ ctx, record, dim: 'overworld', shared, runtime: ctx.runtime, threatened: () => false })
  assert.equal(want(), 'eat')
  hunger = 19
  assert.equal(want(), null)
  assert.equal(shared.dragonFoodTrip, undefined)
  shared.dragonSurfaceTrip = false
  hunger = 17
  assert.equal(food.preview().code, 'FOOD_KEPT')
})

test('a seed-based route resumes a missing-gear refit only after recovery', () => {
  const { ctx, record, inventory } = fixture()
  const s = record.stronghold
  s.seedGuess = s.destination
  delete s.destination
  delete s.triangulated
  assert.equal(needsRefit(ctx, record, inventory), true)
  record.recovery = {}
  assert.equal(needsRefit(ctx, record, inventory), false)
})
