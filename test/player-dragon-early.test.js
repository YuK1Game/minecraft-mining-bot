'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { GEAR } = require('../src/survival/diamond-gear')
const { earlyObjective, runDragonEarly } = require('../src/modes/dragon-early')
const { farmSites, provisionFood } = require('../src/modes/dragon-early-food')
const { chestOf } = require('../src/modes/house/house-spawn')
const house = { done: true, spawn: true, origin: { x: 0, y: 65, z: 0 } }
const kit = GEAR.map(piece => ({ name: 'minecraft:' + piece.output, count: 1 }))
const observed = (items = kit) => ({ known: true, items })
const worn = names => ({ known: true, worn: names.map(name => ({ name })) })
// The armour and shield the base's expansion waits for (live 2026-11-30 16:01-17:20 JST: eight deaths round the plot without them).
const KIT = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'shield'].map((name, index) => ({ slot: 10 + index, name: `minecraft:${name}`, count: 1, durabilityKnown: true, durabilityRemaining: 100 }))

test('reuse the house and survival jobs until actual equipment exists', () => {
  assert.equal(earlyObjective({ inventory: observed([]), house }).id, 'wood')
  assert.equal(earlyObjective({ inventory: observed(), house: null }).id, 'base')
  const inv = tier => observed([{ name: 'minecraft:' + tier + '_pickaxe', count: 1 }])
  assert.equal(earlyObjective({ inventory: inv('wooden'), house }).id, 'stone')
  for (const pick of ['stone', 'iron']) {
    const inventory = inv(pick)
    const memory = { early: {} }
    assert.equal(earlyObjective({ inventory, house, memory }).id, 'home_spawn')
    memory.early.spawnReady = true
    assert.equal(earlyObjective({ inventory, house, memory }).id, 'home_reserve')
    memory.early.reserveReady = true
    const next = earlyObjective({ inventory, house, memory })
    assert.equal(next.id, 'diamond')
    assert.equal(next.legacy, false)
  }
  assert.equal(earlyObjective({ inventory: observed(kit.slice(0, 2)), worn: worn(kit.slice(2).map(piece => piece.name)), house }).id, 'home_spawn')
  assert.equal(earlyObjective({ inventory: { ...observed(), uncertain: true }, house }).id, 'observe')
})

function context (state, supplies, boots = false) {
  const here = chestOf(house.origin)
  // The house's large chest A stands (since 2026-11-19 the reserve step reads the chest's received blocks before it
  // uses it; before, an all-air world was enough because only the record's `done` was read).
  const chest = require('../src/modes/house/house-large-chests').chestPairs(house.origin)[0].flatMap(step => step.cells)
  return {
    signal: new AbortController().signal, cancelled: () => false,
    getFeet: () => here, getBlock: (x, y, z) => ({ known: true, name: chest.some(cell => cell.x === x && cell.y === y && cell.z === z) ? 'minecraft:chest' : 'minecraft:air' }),
    hands: {}, runtime: { armor: () => worn(boots ? ['minecraft:golden_boots'] : []), inventory: () => observed() },
    shared: { playerHouse: house }, memory: { early: state }, supplies,
    operations: { interactions: {}, armor: { equipBest: async () => {} } }
  }
}

test('acquires missing reserve item away from the chest without re-inspecting on every tick', async () => {
  const state = { spawnReady: true }
  let visits = 0, acquisitions = 0
  const ctx = context(state, {
    reserve: async () => ++visits > 1 ? { done: true, reason: 'stocked' } : { done: false, missing: { name: 'iron_sword', count: 1 }, reason: 'missing' },
    acquire: async (name, count) => { assert.equal(name, 'iron_sword'); assert.equal(count, 1); return { done: ++acquisitions === 2, reason: 'craft' } }
  })
  ctx.runtime.inventory = () => observed([{ name: 'minecraft:stone_pickaxe', count: 1 }])
  for (let tick = 0; tick < 3; tick++) assert.equal((await runDragonEarly(ctx)).done, false)
  assert.equal(visits, 1)
  assert.equal(state.reserveReady, undefined)
  assert.equal((await runDragonEarly(ctx)).done, false)
  assert.equal(state.reserveReady, true)
  assert.equal(earlyObjective({ inventory: ctx.runtime.inventory(), house, memory: ctx.memory }).legacy, false)
})

test('Nether handover waits for the worn gold slot and supplies; the reserve stays banked', async () => {
  const state = { spawnReady: true, reserveReady: true }
  const ctx = context(state, { prepare: async () => ({ done: true }) })
  assert.equal((await runDragonEarly(ctx)).done, false)
  assert.equal(ctx.shared.dragonGoldBoots, true)
  ctx.runtime.armor = () => worn(['minecraft:diamond_chestplate', 'minecraft:diamond_leggings', 'minecraft:diamond_helmet', 'minecraft:golden_boots'])
  assert.equal((await runDragonEarly(ctx)).done, true)
  assert.equal(state.outfitted, true)
})

test('a fully read reserve that has lost its meals is replenished before departure', async () => {
  const at = chestOf(house.origin)
  const state = { spawnReady: true, reserveReady: true, reserveAt: at }
  const ctx = context(state, { prepare: async () => ({ done: true }) })
  ctx.runtime.armor = () => worn(['minecraft:diamond_chestplate', 'minecraft:diamond_leggings', 'minecraft:diamond_helmet', 'minecraft:golden_boots'])
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'early'
  const slots = Array.from({ length: 54 }, (_, slot) => ({ slot, known: true, name: null, count: 0 }))
  ctx.shared.playerChestMemory = { seen: new Map([[[at.x, at.y, at.z].join(), slots]]) }
  const out = await runDragonEarly(ctx)
  assert.equal(out.done, false)
  assert.equal(state.reserveReady, false)
  assert.notEqual(state.outfitted, true)
  assert.match(out.reason, /予備.*食料/)
})

test('a half-withdrawn reserve resumes at home before another trip for diamonds', async () => {
  const state = { spawnReady: true, reserveReady: true, reserveAt: chestOf(house.origin) }
  const ctx = context(state, {})
  ctx.memory.lastDeath = { at: 100, dimension: 'overworld', mineDrops: { misses: [] } }
  ctx.memory.stage = 'early'
  const items = [{ name: 'minecraft:iron_pickaxe', count: 1 }, { name: 'minecraft:stone_sword', count: 1 }]
  ctx.runtime.inventory = () => observed(items)
  const out = await runDragonEarly(ctx)
  assert.match(out.reason, /復帰用チェスト/)
  assert.equal(ctx.memory.recovery.rearm, true)
  assert.equal(ctx.memory.recovery.partial, true)
  assert.equal(state.reserveReady, true, 'a decision alone cannot change the reserve receipt')
})

test('farm sites have water, received open cells and do not occupy the starter house', () => {
  const water = 'minecraft:water', dirt = 'minecraft:dirt', air = 'minecraft:air'
  const get = (x, y, z) => ({ known: true, name: y !== 65 ? air : x === 0 && z === 2 ? water : dirt })
  const sites = farmSites(get, house.origin)
  assert.ok(sites.length > 0)
  assert.ok(sites.every(at => at.x < -1 || at.x > 7 || at.z < -1 || at.z > 10))
  assert.deepEqual(farmSites(() => ({ known: false }), house.origin), [])
})

test('food stock is credited from received usable food only', async () => {
  const ctx = { cancelled: () => false, runtime: { raw: () => ({ dimension: 'nether' }), inventory: () => observed([{ name: 'minecraft:chicken', count: 64 }]) } }
  assert.equal((await provisionFood(ctx, 32)).done, false)
  ctx.runtime.inventory = () => observed([{ name: 'minecraft:bread', count: 18 }, { name: 'minecraft:cooked_beef', count: 14 }])
  assert.equal((await provisionFood(ctx, 32)).done, true)
})

test('cooled obsidian requires dry high ground and a verified bucket exchange before the source is removed', async () => {
  const { coolLava } = require('../src/modes/dragon-early-quarry')
  const id = (x, y, z) => [x, y, z].join(',')
  const world = new Map(), block = (name, box, more) => ({ known: true, name: 'minecraft:' + name, boundingBox: box, properties: more, extra: [] })
  const getBlock = (x, y, z) => world.get(id(x, y, z)) ?? block('air', 'empty')
  const lava = { x: 25, y: 64, z: 0 }
  world.set('25,64,0', block('lava', 'empty', { liquid_depth: 0 }))
  world.set('26,64,0', block('stone', 'block'))
  // No head room on the bank itself: only the stand one up and two out is a place to pour from.
  world.set('26,66,0', block('stone', 'block'))
  const inventory = [{ name: 'minecraft:water_bucket', slot: 0, count: 1 }]
  const ctx = {
    memory: { early: {} }, cancelled: () => false, shared: {},
    runtime: { inventory: () => observed(inventory) }, getBlock, getFeet: () => ({ x: 27.5, y: 66, z: 0.5 }),
    supplies: { waterAt: async () => {
      world.set('26,65,0', block('water', 'empty', { liquid_depth: 0 }))
      return { done: true }
    } },
    operations: { inventory: { equip: async () => ({ slot: 0 }) }, interactions: { useDragonItem: async cmd => {
      assert.deepEqual(cmd.position, { x: 26, y: 65, z: 0 })
      world.delete('26,65,0')
      inventory[0].name = 'minecraft:water_bucket'
    } } }
  }
  assert.equal(await coolLava(ctx, [lava]), false)
  world.set('27,65,0', block('stone', 'block'))
  assert.equal(await coolLava(ctx, [lava]), true)
  assert.notEqual(ctx.memory.early.mine.pond.placed, true, 'block observation alone does not prove it was our bucket')
  inventory[0].name = 'minecraft:bucket'
  world.set('25,64,0', block('obsidian', 'block'))
  assert.equal(await coolLava(ctx, []), true)
  assert.equal(ctx.memory.early.mine.pond, undefined)
  assert.equal(inventory[0].name, 'minecraft:water_bucket')
})

test('when no ore is exposed the mineral search returns to the recorded stairs of the same Realm', async () => {
  const { searchMine } = require('../src/modes/dragon-early-quarry')
  const scope = { profile: 'test', realm: { id: '42' }, dimension: 'overworld' }
  const floor = { x: 12, y: 53, z: 8 }
  let walked = null
  const ctx = {
    memory: { early: {} }, runtime: { raw: () => scope }, shared: { tunnelFloors: { scopes: {
      [JSON.stringify(['test', '42', 'overworld'])]: { floors: [floor] }
    } } }, cancelled: () => false, getFeet: () => ({ x: 12.5, y: 59, z: 8.5 }),
    getBlock: (x, y, z) => ({ known: true, name: y === floor.y ? 'minecraft:stone' : 'minecraft:air', boundingBox: y === floor.y ? 'block' : 'empty', extra: [] }),
    hands: { walk: async at => { walked = at; return true } }
  }
  assert.equal(await searchMine(ctx, 'raw_gold'), true)
  assert.deepEqual(walked, { x: 12.5, y: 54, z: 8.5 })
})

test('physical home reserve keeps a working pick, and can re-equip a bare respawn before diamond mining', async () => {
  const { createDragonSupplies } = require('../src/modes/dragon-supplies')
  const { recoverDragon } = require('../src/modes/dragon-recovery')
  const { home } = require('../src/modes/dragon-supply-kit')
  const position = chestOf(house.origin)
  const window = { id: 3, epoch: 1, scope: 'home', position, slotCount: 54 }
  const slots = Array.from({ length: 54 }, (_, slot) => ({ slot, known: true, count: 0, name: null }))
  const stack = (slot, name, count) => ({ slot, name: 'minecraft:' + name, count, known: true })
  const main = [stack(0, 'iron_pickaxe', 1)]
  const record = { stage: 'early', early: { spawnReady: true }, stronghold: {} }
  const transfers = []
  const ctx = context(record.early, {})
  ctx.memory = record
  ctx.runtime.inventory = () => observed(main)
  ctx.runtime.raw = () => ({ dimension: 'overworld', position, health: 20, inventory: observed(main) })
  ctx.operations.crafting = { closeContainer () {} }
  const confirmed = count => ({ serverConfirmed: true, inventoryConfirmed: true, containerConfirmed: true, count })
  ctx.operations.chest = {
    open: async () => ({ windowId: window.id }),
    snapshot: () => ({ window, slots, contentsKnown: true }),
    depositItem: async ({ sourceSlot, count, expectedName }) => {
      const row = main.find(i => i.slot === sourceSlot && i.name === expectedName)
      assert.ok(row.count >= count)
      row.count -= count
      slots[0] = { ...row, slot: 0, count }
      transfers.push(['in', expectedName])
      return confirmed(count)
    },
    withdrawItem: async ({ chestSlot, count, expectedName }) => {
      const row = slots[chestSlot]
      assert.equal(row.name, expectedName)
      assert.ok(row.count >= count)
      row.count -= count
      main.push({ ...row, slot: main.length, count })
      transfers.push(['out', expectedName])
      return confirmed(count)
    }
  }
  ctx.supplies = createDragonSupplies(ctx)
  const stock = () => ctx.supplies.reserve(position, { mode: 'stock', kit: 'home' })
  assert.deepEqual((await stock()).missing, { name: 'iron_pickaxe', count: 2 })
  assert.deepEqual(transfers, [])
  main.push(stack(1, 'diamond_pickaxe', 1))
  await stock()
  assert.deepEqual(transfers, [['in', 'minecraft:iron_pickaxe']])
  main.length = 0
  assert.deepEqual((await stock()).missing, { name: 'iron_pickaxe', count: 1 }, 'one banked pick cannot prove a usable main kit')

  for (const [slot, [name, count]] of home.entries()) slots[slot] = stack(slot, name === 'food' ? 'bread' : name, count)
  record.early.reserveReady = true
  record.recovery = { dimension: 'overworld', cause: 'lava', at: Date.now() }
  for (let i = 0; i <= home.length; i++) await recoverDragon(ctx, record)
  assert.equal(record.recovery, null)
  assert.ok(main.some(i => i.name === 'minecraft:iron_pickaxe' && i.count === 1))
  assert.ok(main.some(i => i.name === 'minecraft:iron_chestplate' && i.count === 1))
  assert.equal(record.early.reserveReady, false)
  assert.equal(earlyObjective({ inventory: observed(main), house, memory: record }).id, 'home_reserve')
  assert.ok(slots.every(i => i.count === 0))
})

test('bare respawn outside an active mine hands back to starter jobs instead of departing unarmed', () => {
  const memory = { early: { spawnReady: true, mine: { branch: { request: { resource: 'raw_iron', targetHeld: 33, layer: 'upper' } } } } }
  // Bare respawn at home (inMine: false): must craft basic tools/weapon before walking to the mine.
  const outsideBare = earlyObjective({ inventory: observed([]), house, memory, inMine: false })
  assert.equal(outsideBare.id, 'wood')
  assert.equal(outsideBare.legacy, true)
  const outsideWooden = earlyObjective({ inventory: observed([{ name: 'minecraft:wooden_pickaxe', count: 1 }]), house, memory, inMine: false })
  assert.equal(outsideWooden.id, 'stone')
  assert.equal(outsideWooden.legacy, true)
  // Once a working stone+ pickaxe is held outside the mine, expedition resumes home_reserve.
  const outsideStone = earlyObjective({ inventory: observed([{ name: 'minecraft:stone_pickaxe', count: 1 }]), house, memory, inMine: false })
  assert.equal(outsideStone.id, 'home_reserve')
  assert.equal(outsideStone.legacy, false)
  // Inside/at the mine site (inMine: true) or when carrying cobblestone to remake a stone pickaxe,
  // a broken pickaxe stays with home_reserve so the mine uses its own chests/cobblestone.
  const insideBroken = earlyObjective({ inventory: observed([]), house, memory, inMine: true })
  assert.equal(insideBroken.id, 'home_reserve')
  assert.equal(insideBroken.legacy, false)
  const outsideWithCobble = earlyObjective({ inventory: observed([{ name: 'minecraft:cobblestone', count: 3 }]), house, memory, inMine: false })
  assert.equal(outsideWithCobble.id, 'home_reserve')
  assert.equal(outsideWithCobble.legacy, false)
})

test('prepareHomeIron burns logs to charcoal for its fuel, gathering it outside without walking back to the furnace every tick', async () => {
  const { prepareHomeIron } = require('../src/modes/dragon-home-iron')
  const { homeTarget } = require('../src/modes/dragon-home-use')
  const items = [{ name: 'minecraft:iron_ingot', count: 24 }]
  const held = name => items.filter(i => (name === 'planks' ? /_planks$/.test(i.name) : name === 'log' ? /_log$/.test(i.name) : i.name === 'minecraft:' + name)).reduce((s, i) => s + i.count, 0)
  const add = (name, count) => { const row = items.find(i => i.name === name); if (row) row.count += count; else items.push({ name, count }) }
  const furnaceAt = homeTarget({ shared: { playerHouse: house }, getBlock: () => ({ known: true, name: 'minecraft:air' }) }, 'furnace').at
  let walksToFurnace = 0, smeltCalls = 0
  let feet = { x: furnaceAt.x, y: furnaceAt.y, z: furnaceAt.z + 1 }
  const ctx = {
    cancelled: () => false,
    shared: { playerHouse: house },
    memory: { early: {} },
    getFeet: () => feet,
    getBlock: (x, y, z) => ({ known: true, name: x === furnaceAt.x && y === furnaceAt.y && z === furnaceAt.z ? 'minecraft:furnace' : 'minecraft:air', boundingBox: y < house.origin.y ? 'block' : 'empty' }),
    hands: { walk: async () => { walksToFurnace++; feet = { x: furnaceAt.x, y: furnaceAt.y, z: furnaceAt.z + 1 }; return true } },
    operations: { quarry: { travelStatus: () => ({ busy: false }) } },
    travelTo: async () => { walksToFurnace++; feet = { x: furnaceAt.x, y: furnaceAt.y, z: furnaceAt.z + 1 }; return { phase: 'arrived' } },
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => observed(items) }
  }
  const smelted = []
  const housePorts = {
    reset () {},
    why: () => null,
    smeltNeed: () => (held('charcoal') > 0 || held('coal') > 0 ? null : { input: 0, fuel: true }),
    smelt: async (at, input, amount, fuel) => {
      smeltCalls++
      smelted.push([input, fuel])
      if (input === 'minecraft:oak_log') { add('minecraft:oak_log', -amount); add('minecraft:oak_planks', -2); add('minecraft:charcoal', amount); return amount }
      if (input === 'minecraft:raw_iron' && held('charcoal') >= 2) { items[0].count = 33; return 9 }
      return 0
    }
  }
  const batch = { target: 33 }
  let plankCalls = 0
  const acquire = async (name, count) => {
    if (name === 'planks') {
      assert.equal(count, 2)
      plankCalls++
      if (plankCalls === 1) { feet = { x: furnaceAt.x + 25, y: furnaceAt.y, z: furnaceAt.z + 25 }; return { done: false, reason: 'planks を準備しています（0/2）。' } }
      add('minecraft:oak_planks', 2)
      return { done: true, reason: 'planks を持ち物で確認しました。' }
    }
    assert.equal(name, 'log')
    assert.equal(count, 2)
    add('minecraft:oak_log', 2)
    return { done: true, reason: 'log を持ち物で確認しました。' }
  }

  // Tick 1: the furnace is opened once, has no fuel; 9 ingots need 2 charcoal, and the planks to burn them are fetched.
  assert.equal((await prepareHomeIron(ctx, batch, { held, house: housePorts, acquire })).done, false)
  assert.equal(smeltCalls, 1)
  assert.equal(batch.fuelTarget, 2)
  // Tick 2: still outside: the furnace is not walked back to; the planks arrive.
  assert.equal((await prepareHomeIron(ctx, batch, { held, house: housePorts, acquire })).done, false)
  assert.equal(smeltCalls, 1, 'must not re-open the furnace while the fuel is still short')
  assert.equal(walksToFurnace, 0, 'must not walk back home after the first exploration step')
  // Tick 3: the logs for the charcoal.
  await prepareHomeIron(ctx, batch, { held, house: housePorts, acquire })
  assert.equal(held('log'), 2)
  // Tick 4 on: back to the house (the walk takes its own tick), where the logs are burnt to charcoal with the planks.
  for (let i = 0; i < 3 && held('charcoal') < 2; i++) await prepareHomeIron(ctx, batch, { held, house: housePorts, acquire })
  assert.deepEqual(smelted.at(-1), ['minecraft:oak_log', 'minecraft:oak_planks'])
  assert.equal(held('charcoal'), 2)
  // Tick 5: the iron is smelted with the charcoal, never with planks.
  const done = await prepareHomeIron(ctx, batch, { held, house: housePorts, acquire })
  assert.equal(done.done, true)
  assert.deepEqual(smelted.at(-1), ['minecraft:raw_iron', 'minecraft:charcoal'])
  assert.equal(held('iron_ingot'), 33)
  assert.equal(batch.fuelTarget, undefined)
})

// Live 2026-11-30 07:44 JST: the stone pickaxe wore out with 72 cobblestone and 17 sticks in the bag.
test('with no pickaxe and three cobblestone carried the next tool is the stone pickaxe, on the road and on the screen', () => {
  const { playerStages } = require('../src/modes/player-stages')
  const item = (name, count) => ({ slot: 0, name: 'minecraft:' + name, count })
  const some = [item('cobblestone', 41), { ...item('stick', 17), slot: 1 }]
  const next = earlyObjective({ inventory: { known: true, items: some }, house: { origin: { x: 0, y: 64, z: 0 }, built: true, done: true } })
  assert.equal(next.id, 'stone')
  assert.equal(next.legacy, true)
  assert.equal(earlyObjective({ inventory: { known: true, items: [item('cobblestone', 2)] }, house: { origin: { x: 0, y: 64, z: 0 }, built: true, done: true } }).id, 'wood', 'two cobblestone make no pickaxe')
  const stages = playerStages({ known: true, items: some })
  assert.equal(stages.stages.find(stage => stage.id === 'wood').reached, true)
  assert.equal(stages.stages.find(stage => stage.id === 'stone').reached, false)
})

// Live 2026-11-30 09:46-09:58 JST: the base's upgrade was the objective, the Waterguard gave way to the mine's open
// order for coal, and nothing finished that order.
test('under the base objective an open order of the mine is finished instead of standing under the build\'s name', async () => {
  const asked = []
  const items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 }, ...KIT]
  const memory = { stage: 'early', early: { spawnReady: true, waterguard: { starter: { ready: true, upgrade: { completed: false } } }, mine: { branch: { request: { resource: 'coal', targetHeld: 8, delivered: false } } } } }
  const ctx = { shared: { playerHouse: house, waterguardAutoBuild: true, playerDiamondFirst: true }, memory, cancelled: () => false, getFeet: () => ({ x: 200, y: 65, z: 200 }),
    runtime: { inventory: () => observed(items), armor: () => worn([]), raw: () => ({ position: { x: 200, y: 66.62, z: 200 } }) },
    supplies: { acquire: async (name, count) => { asked.push([name, count]); return { done: false, reason: '上層の鉄・石炭坑道を施工しています（coal 3/8）。' } } } }
  assert.equal(earlyObjective({ inventory: observed(items), worn: worn([]), house, memory, diamondFirst: true, waterguardAutoBuild: true }).id, 'base_finish')
  const out = await runDragonEarly(ctx)
  assert.deepEqual(asked, [['coal', 8]])
  assert.match(out.reason, /coal 3\/8/)
  memory.early.mine.branch.request.delivered = true
  assert.match((await runDragonEarly(ctx)).reason, /拡張します/)
  assert.equal(asked.length, 1, 'with no open order the build keeps its own name and nothing is asked of the mine')
})

// Live 2026-11-30 10:00-10:33 JST: one coal was looked for through the branches for thirty-three minutes.
// Live 2026-12-01 15:55-16:07 JST: the ten minutes were counted by the clock, eight of them on the way and after wood;
// the bound is ten minutes inside the mine with nothing gained (dragon-build-order.js).
test('an open order that brings nothing in ten minutes of mining is closed and the build goes on; time outside the mine is not counted', async () => {
  let clock = 0, inside = false
  const asked = [], lines = []
  const items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 }, ...KIT]
  const order = { resource: 'coal', targetHeld: 1, delivered: false }
  const memory = { stage: 'early', early: { spawnReady: true, waterguard: { starter: { ready: true, upgrade: { completed: false } } }, mine: { branch: { request: order } } } }
  const ctx = { shared: { playerHouse: house, waterguardAutoBuild: true, playerDiamondFirst: true }, memory, cancelled: () => false, getFeet: () => ({ x: 200, y: 65, z: 200 }), now: () => clock, log: line => lines.push(line), inMine: () => inside,
    runtime: { inventory: () => observed(items), armor: () => worn([]), raw: () => ({ position: { x: 200, y: 66.62, z: 200 } }) },
    supplies: { acquire: async (name, count) => { asked.push([name, count]); return { done: false, reason: 'coal を準備しています（0/1）。' } } } }
  await runDragonEarly(ctx)
  for (let look = 0; look < 10; look++) { clock += 2 * 60000; await runDragonEarly(ctx) }
  assert.equal(order.delivered, false, 'twenty minutes outside the mine')
  assert.equal(asked.length, 11)
  inside = true
  for (let look = 0; look < 4; look++) { clock += 2 * 60000; await runDragonEarly(ctx) }
  assert.equal(order.delivered, false, 'eight minutes inside')
  assert.equal(asked.length, 15)
  clock += 2 * 60000
  assert.match((await runDragonEarly(ctx)).reason, /拡張します/)
  assert.equal(order.delivered, true)
  assert.equal(asked.length, 15, 'not asked again')
  assert.equal(lines.length, 1)
})
// Live 2026-11-30 10:46-11:09 JST: order closed, the Bot stood at the end of a branch under the build's name.
test('under the base objective the Bot inside its mine leaves by the shaft before the build', async () => {
  const items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 }, ...KIT]
  const memory = { stage: 'early', early: { spawnReady: true, waterguard: { starter: { ready: true, upgrade: { completed: false } } }, mine: { branch: { request: { resource: 'coal', targetHeld: 1, delivered: true } } } } }
  let inside = true, left = 0
  const ctx = { shared: { playerHouse: house, waterguardAutoBuild: true, playerDiamondFirst: true }, memory, cancelled: () => false, getFeet: () => ({ x: 200, y: 31, z: 200 }),
    runtime: { inventory: () => observed(items), armor: () => worn([]), raw: () => ({ position: { x: 200, y: 32.62, z: 200 } }) },
    supplies: { acquire: async () => assert.fail('no order is open') },
    leaveMine: async () => { if (!inside) return null; left++; inside = false; return { done: false, reason: '採掘場の入口へ戻り、必要な資材を補給します。' } } }
  assert.match((await runDragonEarly(ctx)).reason, /採掘場の入口へ戻り/)
  assert.match((await runDragonEarly(ctx)).reason, /拡張します/)
  assert.equal(left, 1)
})

test('the base is expanded with the iron armour and a shield carried; with an iron pickaxe alone the kit comes first', () => {
  const pick = { slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 }
  const memory = () => ({ stage: 'early', early: { spawnReady: true, waterguard: { starter: { ready: true, upgrade: { completed: false } } } } })
  const ask = (items, diamondFirst = true) => earlyObjective({ inventory: observed(items), worn: worn([]), house, memory: memory(), diamondFirst, waterguardAutoBuild: true }).id
  assert.equal(ask([pick]), 'diamond_kit')
  assert.equal(ask([pick, ...KIT.slice(0, 4)]), 'diamond_kit', 'no shield')
  assert.equal(ask([pick, ...KIT]), 'base_finish')
  assert.equal(ask([{ slot: 1, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 86 }, ...KIT]), 'base_finish', 'the armour and shield on, the iron pickaxe used up: the expansion goes on')
  assert.notEqual(ask([pick], false), 'diamond_kit', 'without the diamond-first order nothing changes')
})

// Live 2026-12-03 01:57-07:23 JST: the roof was watered two buckets a trip, 255 to 457 of 613 in five and a half hours.
test('with the roof\'s watering long and fewer than four buckets, the armoured Bot brings iron for buckets first', async () => {
  const pick = { slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 }
  const wg = waterlogged => ({ starter: { ready: true, upgrade: { completed: true } }, observed: { waterlogged } })
  const memory = waterlogged => ({ stage: 'early', early: { spawnReady: true, waterguard: wg(waterlogged) } })
  const buckets = n => [{ slot: 20, name: 'minecraft:water_bucket', count: 1 }, { slot: 21, name: 'minecraft:bucket', count: n - 1 }]
  const ask = (items, waterlogged = 457) => earlyObjective({ inventory: observed(items), worn: worn([]), house, memory: memory(waterlogged), diamondFirst: true, waterguardAutoBuild: true })
  assert.equal(ask([pick, ...KIT, ...buckets(2)]).id, 'diamond_kit')
  assert.match(ask([pick, ...KIT, ...buckets(2)]).reason ?? ask([pick, ...KIT, ...buckets(2)]).label ?? '', /バケツ/)
  assert.equal(ask([pick, ...KIT, ...buckets(4)]).id, 'base_finish', 'four carried')
  assert.equal(ask([pick, ...KIT, ...buckets(2)], 600).id, 'base_finish', 'the watering nearly done')
  assert.equal(ask([pick, ...KIT.slice(0, 4), ...buckets(2)]).id, 'diamond_kit', 'no shield: the kit as before')
  const asked = []
  const items = [pick, ...KIT, ...buckets(2)]
  const ctx = { shared: { playerHouse: house, waterguardAutoBuild: true, playerDiamondFirst: true }, memory: memory(457), cancelled: () => false, getFeet: () => ({ x: 200, y: 65, z: 200 }),
    runtime: { inventory: () => observed(items), armor: () => worn([]), raw: () => ({ position: { x: 200, y: 66.62, z: 200 } }) },
    supplies: { acquire: async (name, count) => { asked.push([name, count]); return { done: false, reason: 'バケツを用意しています。' } } } }
  await runDragonEarly(ctx)
  assert.deepEqual(asked, [['bucket', 4]])
})

// Live 2026-12-03 16:17-16:40 JST: under early.base_finish#1 the kit's iron order (raw_iron 3/7) held the Bot in the mine.
test('past the expansion an iron order left by the kit is closed under the base objective, and the build goes on', async () => {
  const asked = [], lines = []
  const items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 }, ...KIT, { slot: 20, name: 'minecraft:bucket', count: 4 }]
  const memory = { stage: 'early', early: { spawnReady: true, waterguard: { starter: { ready: true, upgrade: { completed: true } }, observed: { waterlogged: 457 } }, mine: { branch: { request: { resource: 'raw_iron', targetHeld: 7, delivered: false } } } } }
  const ctx = { shared: { playerHouse: house, waterguardAutoBuild: true, playerDiamondFirst: true }, memory, cancelled: () => false, getFeet: () => ({ x: 200, y: 65, z: 200 }), log: line => lines.push(line),
    runtime: { inventory: () => observed(items), armor: () => worn([]), raw: () => ({ position: { x: 200, y: 66.62, z: 200 } }) },
    supplies: { acquire: async (name, count) => { asked.push([name, count]); return { done: false } } } }
  assert.equal(earlyObjective({ inventory: observed(items), worn: worn([]), house, memory, diamondFirst: true, waterguardAutoBuild: true }).id, 'base_finish')
  await runDragonEarly(ctx)
  assert.deepEqual(asked, [])
  assert.equal(memory.early.mine.branch.request.delivered, true)
  assert.match(lines.join('\n'), /raw_iron の注文は倉庫の施工には要らないため閉じ/)
})

// Live 2026-12-04 05:33-05:43 JST: open cobblestone order (68/65) inside the mine returned done=true without marking
// delivered, leaving the Bot standing still for 10 minutes until orderOverdue fired.
test('a fulfilled cobblestone mine order under base_finish closes immediately and exits the mine instead of standing still', async () => {
  let left = 0
  const items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 }, ...KIT, { slot: 20, name: 'minecraft:bucket', count: 4 }, { slot: 21, name: 'minecraft:cobblestone', count: 64 }, { slot: 22, name: 'minecraft:cobblestone', count: 4 }]
  const order = { resource: 'cobblestone', targetHeld: 65, delivered: false }
  const memory = { stage: 'early', early: { spawnReady: true, waterguard: { starter: { ready: true, upgrade: { completed: true } }, observed: { waterlogged: 600 } }, mine: { branch: { request: order } } } }
  const ctx = { shared: { playerHouse: house, waterguardAutoBuild: true, playerDiamondFirst: true }, memory, cancelled: () => false, getFeet: () => ({ x: 200, y: 47, z: 200 }), inMine: () => true,
    runtime: { inventory: () => observed(items), armor: () => worn([]), raw: () => ({ position: { x: 200, y: 48.62, z: 200 } }) },
    supplies: { acquire: async () => ({ done: true, reason: 'cobblestone を持ち物で確認しました。' }) },
    leaveMine: async () => { left++; return { done: false, reason: '採掘場の入口へ戻り、必要な資材を補給します。' } } }
  await runDragonEarly(ctx)
  assert.equal(order.delivered, true)
  assert.match((await runDragonEarly(ctx)).reason, /採掘場の入口へ戻り/)
  assert.equal(left, 1)
})

test('a remembered lava basin far below with no water of ours is forgotten and the search goes on', async () => {
  const { coolLava } = require('../src/modes/dragon-early-quarry')
  const pond = { bank: { x: 1, y: -55, z: 0 }, stand: { x: 0, y: -53, z: 0 }, water: { x: 1, y: -54, z: 0 }, lava: { x: 2, y: -55, z: 0 }, waits: 0 }
  const logs = []
  let approached = 0
  const ctx = {
    memory: { early: { mine: { pond } } }, cancelled: () => false, shared: {}, log: line => logs.push(line),
    runtime: { inventory: () => observed([{ name: 'minecraft:water_bucket', slot: 0, count: 1 }]) },
    getBlock: (x, y) => ({ known: true, name: y === -54 && x === 0 ? 'minecraft:deepslate' : 'minecraft:air', boundingBox: y === -54 && x === 0 ? 'block' : 'empty', extra: [] }),
    getFeet: () => ({ x: 0.5, y: 66, z: 0.5 }),
    hands: { approach: async () => { approached++; return false } }
  }
  assert.equal(await coolLava(ctx, []), false)
  assert.equal(ctx.memory.early.mine.pond, undefined)
  assert.equal(approached, 0)
  assert.ok(logs.some(line => line.includes('下りながら溶岩を探し直します')))
  assert.deepEqual(ctx.memory.early.mine.lavaHint.lava, pond.lava)
})

test('a lava basin left for its height is taken up again at its level and dug to', async () => {
  const { coolLava } = require('../src/modes/dragon-early-quarry')
  const buildWalk = require('../src/modes/player-build-walk')
  const lavaHint = { bank: { x: 1, y: -55, z: 30 }, stand: { x: 0, y: -53, z: 30 }, water: { x: 1, y: -54, z: 30 }, lava: { x: 2, y: -55, z: 30 } }
  const logs = []
  const ctx = {
    memory: { early: { mine: { lavaHint } } }, cancelled: () => false, shared: {}, log: line => logs.push(line),
    runtime: { inventory: () => observed([{ name: 'minecraft:water_bucket', slot: 0, count: 1 }]) },
    getBlock: (x, y, z) => x === 2 && y === -55 && z === 30 ? { known: true, name: 'minecraft:lava', properties: { liquid_depth: 0 }, extra: [] }
      : y === -54 && x === 0 ? { known: true, name: 'minecraft:deepslate', boundingBox: 'block', extra: [] } : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] },
    getFeet: () => ({ x: 0.5, y: -50, z: 4.5 }),
    hands: { approach: async () => false, walk: async () => false, block: () => null }
  }
  assert.equal(await coolLava(ctx, []), true)
  assert.deepEqual(ctx.memory.early.mine.pond.stand, lavaHint.stand)
  assert.equal(ctx.memory.early.mine.lavaHint, undefined)
  assert.ok(logs.some(line => line.includes('同じ高さまで下りたため')))
  assert.equal(typeof buildWalk.createBuildWalk, 'function')
})

test('lava seen while obsidian is wanted is remembered, once per place, and forgotten once received as something else', () => {
  const { rememberLava } = require('../src/modes/dragon-supply-gather')
  const blocks = new Map()
  const ctx = { memory: { early: {} }, getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? { known: false } }
  assert.deepEqual(rememberLava(ctx, [{ x: 10, y: -55, z: 4 }, { x: 11, y: -55, z: 4 }, { x: 40, y: -40, z: 4 }]), [{ x: 10, y: -55, z: 4 }, { x: 40, y: -40, z: 4 }])
  blocks.set('10,-55,4', { known: true, name: 'minecraft:obsidian' })
  assert.deepEqual(rememberLava(ctx, []), [{ x: 40, y: -40, z: 4 }])
  blocks.set('40,-40,4', { known: true, name: 'minecraft:lava', properties: { liquid_depth: 0 } })
  blocks.set('40,-39,4', { known: true, name: 'minecraft:deepslate', boundingBox: 'block' })
  assert.deepEqual(rememberLava(ctx, []), [], 'a source covered by rock no longer attracts a cooling trip')
})

test('a place the obsidian search gave up on twice is left by a 64 m trip', async () => {
  const { collect } = require('../src/modes/dragon-supply-gather')
  const trips = [], logs = []
  const ctx = {
    memory: { early: { mine: {} } }, shared: {}, cancelled: () => false, log: line => logs.push(line), now: () => 1000,
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => observed([]) },
    getFeet: () => ({ x: 0.5, y: 10, z: 0.5 }), getBlock: () => ({ known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [] }),
    hands: { walk: async () => false, approach: async () => false },
    travelTo: async ({ destination }) => { trips.push(destination) }
  }
  // Every heading from here already failed (dragon-early-quarry.js `searchMine`), and the search gave up 3 m off before.
  ctx.memory.early.mine.stuck = { key: '0,10,0,-1', count: 4 }
  ctx.memory.early.mine.gaveUp = [{ x: 3, z: 0, at: 500 }]
  await collect(ctx, 'obsidian')
  assert.equal(trips.length, 1, logs.join('\n'))
  assert.equal(Math.hypot(trips[0].x, trips[0].z) >= 60, true)
  assert.ok(logs.some(line => line.includes('64m 離れた')))
})

test('2026-12-31 17:27 JST: beside water the bucket is still filled after the walks there spent the five tries', async () => {
  const { collect } = require('../src/modes/dragon-supply-gather')
  for (const [count, water, asks] of [[4, false, 1], [5, false, 0], [5, true, 1], [11, true, 1], [12, true, 0]]) {
    const asked = []
    const ctx = {
      memory: { early: { mine: { stuck: { key: '0,10,0,-1', count: 4 } }, waterFirst: { count, at: 900 } } },
      shared: {}, cancelled: () => false, log: () => {}, now: () => 1000,
      supplies: { acquire: async name => { asked.push(name) } },
      runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => observed([{ name: 'minecraft:bucket', slot: 0, count: 1 }]) },
      getFeet: () => ({ x: 0.5, y: 10, z: 0.5 }),
      getBlock: (x, y, z) => water && x === 6 && y === 9 && z === 0
        ? { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 0 }, extra: [] }
        : { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [] },
      hands: { walk: async () => false, approach: async () => false }, travelTo: async () => {}
    }
    await collect(ctx, 'obsidian')
    assert.equal(asked.filter(name => name === 'water_bucket').length, asks, `${count} tries, water near ${water}`)
  }
})

test('a lava basin whose stand was not reached three times is not chosen again; a far stand is dug to a leg at a time', async () => {
  const { coolLava } = require('../src/modes/dragon-early-quarry')
  const buildWalk = require('../src/modes/player-build-walk')
  const original = buildWalk.createBuildWalk
  const legs = []
  let ok = false
  buildWalk.createBuildWalk = () => async target => { legs.push(target); return { ok } }
  delete require.cache[require.resolve('../src/modes/dragon-early-quarry')]
  const quarry = require('../src/modes/dragon-early-quarry')
  try {
    const block = (name, box = 'block') => ({ known: true, name: 'minecraft:' + name, boundingBox: box, properties: name === 'lava' ? { liquid_depth: 0 } : {}, extra: [] })
    const getBlock = (x, y, z) => x === 30 && y === -55 && z === 0 ? block('lava', 'empty') : y <= -55 || y === -54 && x !== 30 && x !== 31 ? block('stone') : block('air', 'empty')
    const ctx = {
      memory: { early: { mine: {} } }, cancelled: () => false, shared: {}, log: () => {}, now: () => 1000,
      runtime: { inventory: () => observed([{ name: 'minecraft:water_bucket', slot: 0, count: 1 }]) },
      getBlock, getFeet: () => ({ x: 0.5, y: -54, z: 0.5 }),
      hands: { approach: async () => false, walk: async () => false, block: () => null }
    }
    const lava = { x: 30, y: -55, z: 0 }
    assert.equal(await quarry.coolLava(ctx, [lava]), true)
    assert.ok(ctx.memory.early.mine.pond)
    assert.ok(Math.hypot(legs[0].x, legs[0].z) <= 11, JSON.stringify(legs[0]))
    await quarry.coolLava(ctx, [lava]); await quarry.coolLava(ctx, [lava])
    assert.equal(ctx.memory.early.mine.pond, undefined)
    assert.equal(await quarry.coolLava(ctx, [lava]), false, 'the same basin is not chosen again')
  } finally {
    buildWalk.createBuildWalk = original
    delete require.cache[require.resolve('../src/modes/dragon-early-quarry')]
  }
})

// Live 2026-12-06 03:23:54-03:24:04 JST: standing on the bank, the water poured at the feet pushed the Bot into the
// lava beside it. Lava beside the feet with no stand one up and two out is not cooled from where the Bot stands.
test('lava right beside the feet is not cooled by water poured where the Bot stands', async () => {
  const { coolLava } = require('../src/modes/dragon-early-quarry')
  const block = (name, box = 'block') => ({ known: true, name: 'minecraft:' + name, boundingBox: box, properties: name === 'lava' ? { liquid_depth: 0 } : {}, extra: [] })
  const world = new Map([['5,-55,0', block('lava', 'empty')], ['4,-55,0', block('deepslate')]])
  const poured = []
  const ctx = {
    memory: { early: { mine: {} } }, cancelled: () => false, shared: {}, log: () => {},
    runtime: { inventory: () => observed([{ name: 'minecraft:water_bucket', slot: 0, count: 1 }]) },
    getBlock: (x, y, z) => world.get(`${x},${y},${z}`) ?? (y < -55 ? block('deepslate') : block('air', 'empty')),
    getFeet: () => ({ x: 4.5, y: -54.02, z: 0.5 }),
    supplies: { waterAt: async cell => { poured.push(cell) } }
  }
  assert.equal(await coolLava(ctx, [{ x: 5, y: -55, z: 0 }]), false)
  assert.deepEqual(poured, [])
  assert.equal(ctx.memory.early.mine.pond, undefined)
  // A pour at the feet saved before is dropped.
  ctx.memory.early.mine.pond = { bank: { x: 4, y: -55, z: 0 }, stand: { x: 4, y: -54, z: 0 }, water: { x: 4, y: -54, z: 0 }, lava: { x: 5, y: -55, z: 0 }, waits: 0, here: true }
  assert.equal(await coolLava(ctx, []), false)
  assert.deepEqual(poured, [])
  assert.equal(ctx.memory.early.mine.pond, undefined)
})

test('a basin whose water is never poured is left after three pours or three minutes', async () => {
  const { coolLava } = require('../src/modes/dragon-early-quarry')
  const block = (name, box = 'block') => ({ known: true, name: 'minecraft:' + name, boundingBox: box, properties: name === 'lava' ? { liquid_depth: 0 } : {}, extra: [] })
  const world = new Map([['5,-55,0', block('lava', 'empty')], ['4,-55,0', block('deepslate')], ['3,-54,0', block('deepslate')]])
  const poured = [], said = []
  let clock = 1000
  const ctx = {
    memory: { early: { mine: {} } }, cancelled: () => false, shared: {}, log: line => said.push(line), now: () => clock,
    runtime: { inventory: () => observed([{ name: 'minecraft:water_bucket', slot: 0, count: 1 }]) },
    getBlock: (x, y, z) => world.get(`${x},${y},${z}`) ?? (y < -55 ? block('deepslate') : block('air', 'empty')),
    getFeet: () => ({ x: 3.5, y: -53, z: 0.5 }),
    supplies: { waterAt: async cell => { poured.push(cell) } }
  }
  // Live 2026-12-05 21:35-22:00 JST: chosen once, then nothing poured, logged or moved for 25 minutes.
  const lava = [{ x: 5, y: -55, z: 0 }]
  for (let i = 0; i < 3; i++) assert.equal(await coolLava(ctx, lava), true)
  assert.equal(poured.length, 3)
  assert.equal(await coolLava(ctx, lava), false)
  assert.equal(ctx.memory.early.mine.pond, undefined)
  assert.ok(said.some(line => line.includes('別の溶岩を探します')), said.join('\n'))
  assert.equal(await coolLava(ctx, lava), false, 'the same lava is not taken up again at once')

  // The last cut of a long approach has just opened a solid stand.
  // It can pour, but an idle retry at the same place must still expire.
  clock += 30 * 60000
  ctx.memory.early.mine = { pond: { bank: { x: 4, y: -55, z: 0 }, stand: { x: 3, y: -53, z: 0 }, water: { x: 4, y: -54, z: 0 }, lava: { x: 5, y: -55, z: 0 }, waits: 0, carve: true, since: clock - 181000 } }
  assert.equal(await coolLava(ctx, []), true)
  assert.equal(poured.length, 4)
  assert.equal(ctx.memory.early.mine.pond.placed, undefined)
  clock += 181000
  assert.equal(await coolLava(ctx, []), false)

  // A pond that waits without pouring (its water cell not air) ends after three minutes.
  clock += 30 * 60000
  ctx.memory.early.mine = { pond: { bank: { x: 4, y: -55, z: 0 }, stand: { x: 3, y: -53, z: 0 }, water: { x: 4, y: -54, z: 0 }, lava: { x: 5, y: -55, z: 0 }, waits: 0, attempt: { empty: 0, filled: 1 } } }
  world.set('4,-54,0', block('cobblestone'))
  assert.equal(await coolLava(ctx, []), true)
  clock += 3 * 60000 + 1
  assert.equal(await coolLava(ctx, []), false)
  assert.equal(ctx.memory.early.mine.pond, undefined)
})

// Live 2027-01-01 00:29:16-00:30:12 JST: over (-41,47) the trip went on to (-22,31), and from there to (-36,130).
test('over a seen lava the way down starts there, turned toward it, and no trip goes to the next one', async () => {
  const buildWalk = require('../src/modes/player-build-walk')
  const original = buildWalk.createBuildWalk
  const legs = [], trips = []
  buildWalk.createBuildWalk = () => async target => { legs.push(target); return { ok: true } }
  const fresh = () => ['dragon-early-quarry', 'dragon-supply-gather'].forEach(name => delete require.cache[require.resolve('../src/modes/' + name)])
  fresh()
  try {
    const { collect } = require('../src/modes/dragon-supply-gather')
    const scene = (seen, x) => ({
      memory: { early: { mine: {}, lavaSeen: seen.map(p => ({ ...p })) } }, shared: {}, cancelled: () => false, log: () => {}, now: () => 1000,
      runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => observed([{ name: 'minecraft:water_bucket', slot: 0, count: 1 }]) },
      getFeet: () => ({ x: x + 0.5, y: 80, z: 0.5 }), getBlock: (bx, y) => y < 80 && y > 40 ? { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [] } : { known: false },
      hands: { walk: async () => false, approach: async () => false },
      travelTo: async ({ destination }) => { trips.push(destination) }
    })
    const near = { x: 10, y: -55, z: 0 }, next = { x: 60, y: -55, z: 0 }
    await collect(scene([near, next], 0), 'obsidian')
    assert.deepEqual(trips, [])
    assert.deepEqual(legs.at(-1), { x: 3, y: 78, z: 0 })
    await collect(scene([near, next], 14), 'obsidian')
    assert.deepEqual(legs.at(-1), { x: 11, y: 78, z: 0 }, 'past it the stairs turn back')
    await collect(scene([next], 0), 'obsidian')
    assert.deepEqual(trips, [{ x: 60, z: 0 }], 'a lava far off is still gone over first')
  } finally { buildWalk.createBuildWalk = original; fresh() }
})
