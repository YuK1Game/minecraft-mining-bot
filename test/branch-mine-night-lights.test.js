'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { inMain } = require('./helpers/branch-mine-table')
const { workAtNight } = require('../src/modes/mining/mine-night-work')
const { charge, refill } = require('../src/modes/mining/mine-light-refill')
const night = require('../src/modes/mining/mine-night')

test('a completed flint withdrawal can supply arrows underground during the night exit hold', async t => {
  const { w, count, set } = await inMain(t)
  const { ctx, branch } = w
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.shared.expeditionStarterOnly = true
  ctx.runtime.hostiles = () => []
  branch.request = { resource: 'diamond', layer: 'lower', requester: 'stronghold', targetHeld: 3 }
  ctx.shared.mineFetch = { name: 'flint', done: true, mine: branch }
  for (const [name, amount] of Object.entries({ crafting_table: 1, stick: 4, flint: 5, feather: 3, arrow: 5 })) set(name, amount)
  const climbs = w.climbs.length
  night.hold(ctx)
  assert.equal(await workAtNight(ctx, { danger: true }), null)
  const result = await workAtNight(ctx)
  assert.match(result?.reason ?? '', /矢を8本/)
  assert.equal(count('arrow'), 13)
  assert.equal(count('stick'), 2)
  assert.equal(count('crafting_table'), 1)
  assert.ok(ctx.shared.mineNightHold)
  assert.equal(w.climbs.length, climbs)
})

test('night charcoal keeps material for four logs and at least one more pick', () => {
  const logs = count => ({ name: 'minecraft:oak_log', count })
  assert.equal(charge([logs(5)], 5), null)
  assert.equal(charge([logs(12)], 2), null)
  assert.equal(charge([logs(8)], 10).amount, 3)
  assert.equal(charge([logs(8), { name: 'minecraft:oak_planks', count: 3 }], 10).amount, 4)
  assert.equal(charge([logs(8), { name: 'minecraft:warped_planks', count: 3 }], 10).fuel, undefined)
})

test('a ready stronghold recipe can use spare wood at night without taking a surface trip or bypassing an active vein', async t => {
  const { w, count, set, placed } = await inMain(t)
  const { ctx, branch } = w
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.memory.goal = { key: 'stronghold' }
  branch.request = { layer: 'upper', requester: 'stronghold', resource: 'diamond', targetHeld: 2 }
  for (const [name, amount] of Object.entries({ crafting_table: 0, oak_log: 5, diamond_pickaxe: 1, stick: 1, diamond: 2 })) set(name, amount)
  const climbs = w.climbs.length
  night.hold(ctx)
  ctx.memory.stronghold.departed = true
  assert.equal(night.held(ctx)?.wait.code, 'DAWN')
  ctx.memory.stronghold.departed = false
  branch.vein = { closing: true }
  assert.equal(night.held(ctx)?.wait.code, 'DAWN')
  delete branch.vein
  assert.equal(night.held(ctx), null)
  for (let i = 0; i < 4 && !count('diamond_sword'); i++) await ctx.supplies.acquire('diamond_sword', 1)
  assert.equal(count('diamond_sword'), 1)
  assert.equal(count('diamond'), 0)
  assert.equal(placed.length, 1)
  assert.equal(w.climbs.length, climbs)
})

for (const resource of ['diamond', 'raw_iron']) test(`using the chest pair in a new ${resource} room does not interrupt mining, but the outpost still needs a replacement`, async t => {
  const { w, set } = await inMain(t)
  const { ctx, branch } = w
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.memory.nether = { roundTrip: true }
  branch.request = { layer: 'upper', resource, requester: 'stronghold', targetHeld: 7 }
  set('ender_eye', 14)
  set('bed', 1)
  set('chest', 0)
  const calls = []
  let equipped = false
  ctx.supplies = {
    acquire: async (name, n) => { calls.push([name, n]); return { reason: 'replacing' } },
    prepare: async kind => { calls.push(kind); return { done: equipped, reason: 'mining' } }
  }
  const job = require('../src/modes/dragon-stronghold').createDragonStronghold(ctx)
  assert.equal((await job.step(ctx.memory)).reason, 'mining')
  assert.deepEqual(calls, ['end'])
  ctx.shared.mineFetch = { name: 'chest', target: 2, mine: branch }
  assert.equal((await job.step(ctx.memory)).reason, 'replacing', 'a withdrawal owns its descent through the next tick')
  assert.deepEqual(calls.at(-1), ['minecraft:chest', 2])
  delete ctx.shared.mineFetch
  equipped = true
  assert.equal((await job.step(ctx.memory)).reason, 'replacing')
  assert.deepEqual(calls.at(-1), ['minecraft:chest', 2])
  assert.ok(!ctx.memory.stronghold.departed)
  set('chest', 2)
  await job.step(ctx.memory)
  assert.equal(ctx.memory.stronghold.departed, true)
})

test('the night crew crafts the outpost pick after the complete active set before the surface supply trip', async t => {
  const { w, count, set } = await inMain(t)
  const { ctx, branch } = w
  const { end, orderForMine } = require('../src/modes/dragon-supply-kit')
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.runtime.armor = () => ({ known: true, worn: ['helmet', 'chestplate', 'leggings', 'boots']
    .map(piece => ({ name: 'minecraft:diamond_' + piece, count: 1 })) })
  branch.request = { resource: 'diamond', layer: 'lower', requester: 'stronghold', targetHeld: 3 }
  for (const [name, amount] of Object.entries({ crafting_table: 0, diamond_pickaxe: 1, diamond_sword: 1,
    diamond: 3, stick: 4, oak_log: 7, cooked_porkchop: 8 })) set(name, amount)
  const pickGoal = () => orderForMine(ctx, end).filter(([name]) => name === 'diamond_pickaxe').at(-1)[1]
  ctx.memory.recovery = {}
  assert.equal(pickGoal(), 1)
  delete ctx.memory.recovery
  w.raw.gameRules = { keepinventory: true }
  assert.equal(pickGoal(), 1)
  w.raw.gameRules = { keepinventory: false }
  assert.equal(pickGoal(), 2)
  ctx.shared.mineFetch = { name: 'flint', target: 30, mine: branch }
  assert.equal(pickGoal(), 1)
  delete ctx.shared.mineFetch
  const prior = ctx.getFeet
  const ladder = branch.plan.shaft.ladder
  ctx.getFeet = () => ({ x: ladder.x + 0.5, y: branch.plan.shaft.topY - 0.85, z: ladder.z + 0.5 })
  assert.equal(pickGoal(), 1)
  ctx.getFeet = prior
  const climbs = w.climbs.length
  night.hold(ctx)
  assert.equal(night.held(ctx), null)
  for (let i = 0; i < 5 && count('diamond_pickaxe') < 2; i++) await ctx.supplies.prepare('end')
  assert.equal(count('diamond_pickaxe'), 2)
  assert.equal(count('diamond'), 0)
  assert.equal(w.climbs.length, climbs)
  assert.equal(require('../src/modes/mining/mine-table').diamondTable(ctx), null)
  ctx.memory.stronghold.departed = true
  assert.equal(pickGoal(), 1)
})

test('an underground floor refill at night can resume at a full batch of spare deepslate', async t => {
  const { w, set, count } = await inMain(t)
  const { ctx, branch } = w
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  branch.request = { resource: 'diamond', layer: 'upper', requester: 'stronghold', targetHeld: 3 }
  for (const [name, amount] of Object.entries({ crafting_table: 1, cobblestone_slab: 0, cobbled_deepslate_slab: 0,
    cobblestone: 1, cobbled_deepslate: 34, torch: 15 })) set(name, amount)
  night.hold(ctx)
  assert.equal(night.held(ctx)?.wait?.code, 'DAWN', 'three spare stones of mismatched types')
  set('cobbled_deepslate', 35)
  assert.equal(night.held(ctx), null)
  const climbs = w.climbs.length
  for (let i = 0; i < 4 && !count('cobbled_deepslate_slab'); i++) {
    await ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: branch.request })
  }
  assert.equal(count('cobbled_deepslate_slab'), 6)
  assert.ok(count('cobbled_deepslate') >= 32)
  assert.equal(w.climbs.length, climbs)
})

test('a deep gallery may craft the furnace only from a full, advertised stone recipe with a reserve', async t => {
  const { w, count, set } = await inMain(t)
  const { ctx, branch } = w
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.shared.expeditionStarterOnly = true
  ctx.runtime.hostiles = () => []
  ctx.minePorts.house.smelt = async () => assert.fail('do not smelt before placing the received furnace')
  branch.request = { resource: 'diamond', layer: 'lower', requester: 'stronghold', targetHeld: 5 }
  branch.refillTorches = true
  for (const [name, amount] of Object.entries({ coal: 0, charcoal: 0, torch: 1, oak_log: 6, oak_planks: 4,
    furnace: 0, crafting_table: 1, cobblestone: 1, cobbled_deepslate: 40, stick: 8 })) set(name, amount)
  night.hold(ctx)
  ctx.runtime.deepFurnaceRecipe = () => false
  assert.equal(await workAtNight(ctx), null)
  ctx.runtime.deepFurnaceRecipe = () => true
  set('cobbled_deepslate', 39)
  assert.equal(await workAtNight(ctx), null, 'one normal stone cannot be added to the alternative stack')
  set('cobbled_deepslate', 40)
  const out = await workAtNight(ctx)
  assert.match(out.reason, /木炭用のかまどを作りました/)
  assert.equal(count('cobblestone'), 2, 'the wall block dug out for the bench adds one stone')
  assert.equal(count('cobbled_deepslate'), 32)
  assert.equal(count('furnace'), 1)
})

test('a full pack keeps the alternative furnace recipe plus a reserve through the night deposit', async t => {
  const { w, count, set } = await inMain(t)
  const { ctx, branch } = w
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.shared.expeditionStarterOnly = true
  ctx.runtime.hostiles = () => []
  ctx.runtime.deepFurnaceRecipe = () => true
  ctx.minePorts.house.smelt = async () => assert.fail('no furnace yet')
  branch.request = { resource: 'diamond', layer: 'upper', requester: 'stronghold', targetHeld: 5 }
  branch.refillTorches = true
  for (const [name, amount] of Object.entries({ coal: 0, charcoal: 0, torch: 1, oak_log: 6, oak_planks: 4,
    furnace: 0, crafting_table: 1, cobblestone: 1, cobbled_deepslate: 0, stick: 8 })) set(name, amount)
  const { occupied } = require('../src/modes/mining/mine-carry')
  w.give('cobbled_deepslate', (34 - occupied(w.inv)) * 64)
  assert.equal(occupied(w.inv), 34)
  night.hold(ctx)
  const out = await workAtNight(ctx)
  assert.match(out?.reason ?? '', /収納.*空き\d+枠/)
  assert.ok(count('cobbled_deepslate') >= 40)
  await workAtNight(ctx)
  assert.equal(count('furnace'), 1)
  assert.ok(count('cobbled_deepslate') >= 32)
})

test('received charcoal survives a delayed recovery and the old furnace cannot hold up the next refill', async t => {
  const { w, count, set } = await inMain(t)
  const { ctx, branch } = w
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.shared.expeditionStarterOnly = true
  ctx.runtime.hostiles = () => []
  branch.request = { resource: 'diamond', layer: 'upper', requester: 'stronghold', targetHeld: 5 }
  branch.refillTorches = true
  for (const [name, amount] of Object.entries({ coal: 0, charcoal: 2, stick: 8, torch: 0, furnace: 0 })) set(name, amount)
  const p = { x: Math.floor(w.feet().x) + 1, y: 66, z: Math.floor(w.feet().z) }
  w.put(p, 'furnace')
  branch.torchOven = { layer: 'upper', position: p, input: 'minecraft:birch_log', amount: 2, fuel: 'minecraft:oak_planks' }
  ctx.minePorts.house.smelt = async () => assert.fail('never burn a received batch twice')
  let attempts = 0
  ctx.operations.playerWorkstations.recoverAt = async () => {
    attempts++
    return { phase: 'deferred', code: 'STATION_MINING_DENIED' }
  }
  const save = ctx.saveMine
  ctx.saveMine = async () => false
  night.hold(ctx)
  await workAtNight(ctx)
  assert.equal(count('charcoal'), 2)
  assert.ok(!branch.torchOven.received)
  ctx.saveMine = save
  await workAtNight(ctx)
  assert.equal(count('torch'), 8)
  assert.equal(count('charcoal'), 0)
  assert.equal(branch.torchOven.received, true)
  for (let i = 0; i < 3; i++) await refill(ctx, branch, 24000)
  assert.equal(attempts, 1)
  assert.equal(branch.torchOven, undefined)
  assert.equal(count('furnace'), 0)
  assert.equal(w.getBlock(p.x, p.y, p.z).name, 'minecraft:furnace')
  branch.torchOven = { layer: 'lower', position: { ...p, y: 22 }, received: true }
  assert.equal(await refill(ctx, branch, 24000), null, 'no additional wait for a remote station')
  assert.equal(branch.torchOven, undefined)
  assert.equal(attempts, 1)
})

test('the stronghold night shift crafts, smelts and recovers the furnace at the current level, then releases the same ore order', async t => {
  const { w, count, set } = await inMain(t)
  const { ctx, branch } = w
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.shared.expeditionStarterOnly = true
  ctx.runtime.hostiles = () => []
  branch.request = { resource: 'diamond', layer: 'lower', requester: 'stronghold', targetHeld: 3 }
  branch.refillTorches = true
  const request = structuredClone(branch.request), climbs = w.climbs.length
  for (const [name, amount] of Object.entries({ coal: 0, charcoal: 0, torch: 0, oak_log: 8, oak_planks: 0,
    furnace: 0, crafting_table: 1, cobblestone: 80, stone_sword: 1, stick: 10 })) set(name, amount)
  let receipt = false, fired = 0
  ctx.minePorts.house.smelt = async (at, input, qty, fuel, countFuel, output) => {
    fired++
    assert.equal(w.getBlock(at.x, at.y, at.z).name, 'minecraft:furnace')
    assert.deepEqual([input, qty, fuel, countFuel, output], ['minecraft:oak_log', 3, 'minecraft:oak_planks', 2, 'minecraft:charcoal'])
    if (receipt) {
      set('oak_log', count('oak_log') - qty)
      set('oak_planks', count('oak_planks') - countFuel)
      set('charcoal', qty)
    }
    return qty
  }
  const old = ctx.operations.playerWorkstations.recoverAt
  ctx.operations.playerWorkstations.recoverAt = async p => {
    if (w.getBlock(p.x, p.y, p.z).name !== 'minecraft:furnace') return old(p)
    assert.ok(receipt, 'no recovery before charcoal in the bag')
    w.put(p, 'air')
    w.give('furnace')
    return { phase: 'completed' }
  }
  night.hold(ctx)
  assert.equal(await workAtNight(ctx, { danger: true }), null)
  ctx.memory.stronghold.departed = true
  assert.equal(await workAtNight(ctx), null)
  ctx.memory.stronghold.departed = false
  w.inv.uncertain = true
  assert.equal(await workAtNight(ctx), null)
  w.inv.uncertain = false
  for (let i = 0; i < 6 && !fired; i++) await workAtNight(ctx)
  assert.equal(fired, 1, JSON.stringify(w.lines.slice(-5)))
  assert.equal(count('torch'), 0)
  assert.ok(branch.torchOven)
  receipt = true
  for (let i = 0; i < 4 && !count('torch'); i++) await workAtNight(ctx)
  assert.equal(count('torch'), 12)
  assert.equal(count('stick'), 7)
  assert.equal(count('oak_log'), 4)
  assert.equal(count('crafting_table'), 1)
  assert.equal(count('furnace'), 1)
  assert.equal(branch.torchOven, undefined)
  assert.equal(ctx.shared.mineNightHold, undefined)
  assert.deepEqual(branch.request, request)
  assert.equal(w.climbs.length, climbs)
})

test('2026-12-31 13:45 JST: the first diamond order makes its torches at the face instead of waiting for the morning', async t => {
  const { w, count, set } = await inMain(t)
  const { ctx, branch } = w
  ctx.memory.stage = 'early'
  ctx.shared.expeditionStarterOnly = true
  ctx.runtime.hostiles = () => []
  ctx.runtime.deepFurnaceRecipe = () => true
  branch.request = { resource: 'diamond', layer: 'upper', requester: 'early', targetHeld: 8 }
  for (const [name, amount] of Object.entries({ coal: 0, charcoal: 0, torch: 0, oak_log: 9, oak_planks: 0,
    furnace: 0, crafting_table: 1, cobblestone: 2, cobbled_deepslate: 368, stone_sword: 1, stick: 9 })) set(name, amount)
  ctx.minePorts.house.smelt = async (at, input, qty, fuel, countFuel) => {
    set('oak_log', count('oak_log') - qty)
    set('oak_planks', count('oak_planks') - countFuel)
    set('charcoal', qty)
    return qty
  }
  const old = ctx.operations.playerWorkstations.recoverAt
  ctx.operations.playerWorkstations.recoverAt = async p => {
    if (w.getBlock(p.x, p.y, p.z).name !== 'minecraft:furnace') return old(p)
    w.put(p, 'air')
    w.give('furnace')
    return { phase: 'completed' }
  }
  const climbs = w.climbs.length
  night.hold(ctx)
  for (let i = 0; i < 10 && count('torch') < 8; i++) await workAtNight(ctx)
  assert.ok(count('torch') >= 8, JSON.stringify(w.lines.slice(-5)))
  assert.ok(count('oak_log') >= 4)
  assert.equal(w.climbs.length, climbs)
})

test('2026-12-31 13:51 JST: a furnace is made of the cobbled deepslate carried, only by the advertised recipe', async t => {
  for (const known of [true, false]) {
    const { w, count, set, crafted } = await inMain(t)
    const { ctx } = w
    ctx.runtime.deepFurnaceRecipe = () => known
    for (const [name, amount] of Object.entries({ furnace: 0, crafting_table: 1, cobblestone: 2, cobbled_deepslate: 100 })) set(name, amount)
    ctx.mineSupplyWork = true
    for (let i = 0; i < 4 && !count('furnace'); i++) await ctx.supplies.acquire('furnace', 1)
    const made = crafted.some(row => row.output === 'minecraft:furnace')
    if (known) {
      assert.ok(made)
      assert.equal(count('cobbled_deepslate'), 92)
    } else assert.equal(count('cobbled_deepslate'), 100)
  }
})
