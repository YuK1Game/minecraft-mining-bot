'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { planWaterguardSupply: plan, ensureWaterguardMaterial: ensure, supplyView } = require('../src/modes/house/waterguard-supply')
const { RETAIN } = require('../src/modes/mining/mine-carry')
const { createCrafting } = require('../src/actions/crafting')
const { createHousePorts } = require('../src/modes/house/house-ports')

function fixture (quantities = {}) {
  const inventory = { known: true, items: [] }, calls = []
  const set = (name, amount) => {
    name = 'minecraft:' + name.replace(/^minecraft:/, '')
    inventory.items = inventory.items.filter(row => row.name !== name)
    while (amount > 0) { inventory.items.push({ name, count: Math.min(64, amount) }); amount -= 64 }
    inventory.items.forEach((row, slot) => { row.slot = slot })
  }
  for (const [name, amount] of Object.entries(quantities)) set(name, amount)
  const have = name => inventory.items.filter(row => row.name === 'minecraft:' + name).reduce((n, row) => n + row.count, 0)
  const ctx = {
    shared: {}, memory: { early: {} }, getInventory: () => inventory, getBlock: () => ({ known: true, name: 'minecraft:chest' }), getFeet: () => ({ x: 0, y: 1, z: 0 }), cancelled: () => false,
    house: { craft: async (...args) => { calls.push(['craft', ...args]); return true }, smelt: async (...args) => { calls.push(['smelt', ...args]); return 0 }, smeltNeed: () => null, why: () => null },
    supplies: { station: async name => { calls.push(['station', name]); return { x: 1, y: 1, z: 1 } }, acquire: async (...args) => { calls.push(['acquire', ...args]); return { done: false } } }
  }
  return { ctx, inventory, calls, set, have }
}
const step = item => ({ kind: 'place', item, origin: { x: 0, y: 0, z: 0 } })

test('all multi-output recipes budget whole crafts and preserve shared mining reserves', () => {
  const cases = [
    ['cobblestone_slab', { cobblestone: 70, cobblestone_slab: RETAIN.cobblestone_slab }, 7, 'minecraft:cobblestone_slab', 2, 6],
    ['cobblestone_stairs', { cobblestone: 76 }, 5, 'minecraft:stone_stairs', 2, 4],
    ['cobblestone_wall', { cobblestone: 76 }, 7, 'minecraft:cobblestone_wall', 2, 6],
    // An iron pickaxe is carried: without one, three iron are the pickaxe's (pickaxe-iron.js).
    ['iron_door', { iron_ingot: 6, iron_pickaxe: 1 }, 2, 'minecraft:iron_door', 1, 3],
    ['wooden_trapdoor', { oak_planks: 44 }, 3, 'minecraft:trapdoor', 2, 2],
    ['wooden_door', { birch_planks: 38 }, 1, 'minecraft:birch_door', 1, 3],
    ['ladder', { ladder: RETAIN.ladder, stick: RETAIN.stick + 14 }, 4, 'minecraft:ladder', 2, 3],
    ['torch', { torch: RETAIN.torch, stick: RETAIN.stick + 2, coal: RETAIN.coal + 2 }, 5, 'minecraft:torch', 2, 4],
    ['chest', { oak_planks: 48 }, 2, 'minecraft:chest', 2, 1]
  ]
  for (const [name, held, amount, output, times, yield_] of cases) {
    const f = fixture(held), out = plan(f.ctx, step(name), { amount })
    assert.equal(out.ready, false, name)
    assert.deepEqual(out.operation, { kind: 'craft', output, times, yield: yield_, table: name !== 'torch' }, name)
    assert.equal(out.reserve.cobblestone, RETAIN.cobblestone)
  }
})

test('partial usable stock builds immediately; reserved slabs and cobbled deepslate are not surplus cobblestone', () => {
  const f = fixture({ cobblestone: 64, cobbled_deepslate: 300, cobblestone_slab: 128 })
  assert.equal(plan(f.ctx, step('cobblestone')).ready, false)
  assert.equal(plan(f.ctx, step('cobblestone_slab')).ready, false)
  f.set('cobblestone_slab', 129)
  assert.equal(plan(f.ctx, step('cobblestone_slab')).ready, true)
  assert.equal(plan(f.ctx, step('cobblestone_slab')).usable, 1)
})

test('a new chest pair requires both usable chest items before the first half is placed', () => {
  const f = fixture({ chest: 1, oak_planks: 40 })
  assert.equal(plan(f.ctx, step('chest'), { minimum: 2 }).ready, false)
  assert.deepEqual(plan(f.ctx, step('chest'), { minimum: 2 }).operation, { kind: 'craft', output: 'minecraft:chest', times: 1, yield: 1, table: true })
  assert.equal(plan(f.ctx, step('chest'), { minimum: 1 }).ready, true)
})

test('unbuilt mine shaft and storage reservations override the normal carry minimum', () => {
  const f = fixture({ ladder: 40, stick: 42, chest: 4 })
  const positions = [{ x: 1, y: 16, z: 1 }, { x: 2, y: 16, z: 1 }, { x: 4, y: 16, z: 1 }, { x: 5, y: 16, z: 1 }]
  f.ctx.getBlock = () => ({ known: true, name: 'minecraft:air' })
  f.ctx.memory.early.mine = { branch: { request: { resource: 'raw_iron', targetHeld: 8, layer: 'upper' }, shaft: { depth: 70 }, storage: { pairs: {} }, plan: {
    shaft: { topY: 70, ladder: { x: 0, z: 0 } }, layers: [{ id: 'upper', y: 16 }], storage: [{ layer: 'upper', pairs: [{ id: 'first', positions: positions.slice(0, 2) }, { id: 'second', positions: positions.slice(2) }] }]
  } } }
  const view = supplyView(f.ctx)
  assert.equal(view.keep.ladder, 56)
  assert.equal(view.keep.stick, 42)
  assert.equal(view.keep.chest, 4)
  assert.equal(view.free('ladder'), 0)
  assert.equal(view.free('stick'), 0)
  assert.equal(view.free('chest'), 0)
})

test('ordinary building defers gathering and never replaces an unfinished mining request', async () => {
  const f = fixture({ cobblestone: 64, diamond: 1 }), request = { resource: 'diamond', targetHeld: 3, layer: 'lower' }
  const branch = { request, progress: { lower: { cursor: 71 } }, shaft: { depth: -55 } }
  f.ctx.memory.early.mine = { branch }
  const before = JSON.stringify(branch)
  for (const allowGather of [false, true]) {
    const out = await ensure(f.ctx, step('cobblestone'), { allowGather })
    assert.equal(out.deferred, true)
    assert.deepEqual(out.request, { name: 'cobblestone', target: 128 })
    assert.equal(f.calls.length, 0)
    assert.equal(JSON.stringify(branch), before)
  }
  f.set('diamond', 3)
  branch.segmentTask = { stepId: 'lower:branch-4', cursor: 71 }
  assert.equal((await ensure(f.ctx, step('cobblestone'), { allowGather: true })).deferred, true, 'held ore still belongs to the unfinished segment until return')
  assert.equal(f.calls.length, 0)
})

test('one matching collection request resumes and only actual inventory makes it ready', async () => {
  const f = fixture({ cobblestone: 64 })
  f.ctx.memory.early.mine = { branch: { request: { resource: 'cobblestone', targetHeld: 128 }, progress: { upper: { cursor: 8 } } } }
  f.ctx.supplies.acquire = async (name, amount) => { f.calls.push([name, amount]); return { done: true } }
  let out = await ensure(f.ctx, step('cobblestone'), { allowGather: true })
  assert.equal(out.ready, false)
  assert.equal(out.progressed, false)
  f.ctx.supplies.acquire = async (name, amount) => { f.set(name, amount); return { done: true } }
  out = await ensure(f.ctx, step('cobblestone'), { allowGather: true })
  assert.equal(out.ready, true)
  assert.equal(out.progressed, true)
  assert.equal(f.ctx.memory.early.mine.branch.progress.upper.cursor, 8)
})

test('a received chest hint is re-opened before its stock counts and explicit unread pairs are inspected', async () => {
  const f = fixture({ cobblestone: 64 }), position = { x: 3, y: 1, z: 0 }
  const slots = Array.from({ length: 54 }, (_, slot) => ({ slot, name: null, count: 0 }))
  slots[0] = { slot: 0, name: 'minecraft:cobblestone', count: 64 }
  f.ctx.shared.playerChestMemory = { seen: new Map([['3,1,0', slots]]) }
  assert.equal(plan(f.ctx, step('cobblestone')).ready, false)
  f.ctx.supplies.withdraw = async (pos, name, target) => { assert.deepEqual(pos, position); assert.equal(target, 128); f.set(name, target); return { done: true } }
  assert.equal((await ensure(f.ctx, step('cobblestone'))).ready, true)
  f.set('cobblestone', 64)
  delete f.ctx.shared.playerChestMemory
  assert.equal(plan(f.ctx, step('cobblestone'), { stockPositions: [position] }).operation.kind, 'withdraw')
})

test('one empty or filled bucket is reused across all water operations', () => {
  const f = fixture({ bucket: 1 }), water = { kind: 'waterlog', item: 'water_bucket' }
  assert.deepEqual([plan(f.ctx, water).ready, plan(f.ctx, water).item, plan(f.ctx, water).needsRefill], [true, 'minecraft:bucket', true])
  f.set('bucket', 0); f.set('water_bucket', 1)
  assert.deepEqual([plan(f.ctx, water).ready, plan(f.ctx, water).item, plan(f.ctx, water).needsRefill], [true, 'minecraft:water_bucket', false])
  f.set('water_bucket', 0); f.set('iron_ingot', 3); f.set('iron_pickaxe', 1)
  assert.deepEqual(plan(f.ctx, water).operation, { kind: 'craft', output: 'minecraft:bucket', times: 1, yield: 1, table: true })
})

// Live 2026-11-30 14:34 JST: the blueprint's own step names the native item.
test('a trapdoor step with its native item minecraft:trapdoor is crafted from planks, not asked of the gathering', () => {
  const f = fixture({ oak_planks: 44 })
  const out = plan(f.ctx, { ...step('wooden_trapdoor'), nativeItem: 'minecraft:trapdoor' }, { amount: 2 })
  assert.deepEqual(out.operation, { kind: 'craft', output: 'minecraft:trapdoor', times: 1, yield: 2, table: true })
  assert.equal(out.request ?? null, null)
})

test('matching plank species are made from surplus logs without consuming reserved wood', async () => {
  const f = fixture({ oak_planks: 32, birch_log: 10 })
  const out = plan(f.ctx, step('wooden_trapdoor'), { amount: 2 })
  assert.deepEqual(out.operation, { kind: 'craft', output: 'minecraft:birch_planks', times: 2, yield: 4, table: false })
  const view = supplyView(f.ctx)
  assert.equal(view.materialLimits['minecraft:oak_planks'], 0)
  assert.equal(view.materialLimits['minecraft:birch_log'], 2)
})

test('stone buttons smelt surplus cobblestone using unreserved fuel and verify both receipts', async () => {
  const f = fixture({ cobblestone: 68, coal: 16, oak_planks: 35 })
  f.ctx.house.smelt = async (at, input, amount, fuel, fuelCount, output, options) => {
    assert.equal(input, 'minecraft:cobblestone'); assert.equal(amount, 4)
    assert.equal(fuel, 'minecraft:oak_planks'); assert.equal(fuelCount, 3)
    assert.equal(options.materialLimits()['minecraft:coal'], 0)
    assert.equal(options.materialLimits()['minecraft:cobblestone'], 4)
    assert.equal(options.waitBatch, 2)
    f.set('cobblestone', 64); f.set('oak_planks', 32); f.set('stone', 4)
    return 4
  }
  let out = await ensure(f.ctx, step('stone_button'), { amount: 4 })
  assert.equal(out.ready, false); assert.equal(out.progressed, true)
  f.ctx.house.craft = async (output, times, at, options) => {
    assert.equal(output, 'minecraft:stone_button'); assert.equal(times, 4)
    assert.equal(options.materialLimits()['minecraft:stone'], 4)
    f.set('stone', 0); f.set('stone_button', 4)
    return true
  }
  out = await ensure(f.ctx, step('stone_button'), { amount: 4 })
  assert.equal(out.ready, true)
})

test('charcoal bootstraps torches without burning protected coal or using a false smelt result', async () => {
  const f = fixture({ torch: 32, stick: 17, coal: 16, birch_log: 9, birch_planks: 33 })
  const first = plan(f.ctx, step('torch'), { amount: 4 })
  assert.equal(first.operation.kind, 'smelt')
  assert.equal(first.operation.output, 'minecraft:charcoal')
  assert.equal(first.operation.input, 'minecraft:birch_log')
  assert.equal(first.operation.fuel, 'minecraft:birch_planks')
  f.ctx.house.smelt = async () => 99
  const out = await ensure(f.ctx, step('torch'), { amount: 4 })
  assert.equal(out.ready, false); assert.equal(out.progressed, false)
  f.ctx.getInventory = () => null
  assert.equal(plan(f.ctx, step('torch')).code, 'WATERGUARD_INVENTORY_UNKNOWN')
})

test('actual server recipe selection skips protected coal and consumes only permitted charcoal', async () => {
  const packets = [], extra = { has_nbt: 'false', can_place_on: [], can_destroy: [] }
  const raw = (id, count, stackId) => ({ network_id: id, count, metadata: 0, has_stack_id: id > 0, stack_id: stackId, block_runtime_id: 0, extra })
  const crafting = createCrafting({ client: { queue: (name, params) => packets.push({ name, params }) }, getState: () => ({ phase: 'spawned', gameMode: 'survival', runtimeEntityId: '1', health: 20 }) })
  crafting.applyPacket('start_game', { server_authoritative_inventory: true })
  crafting.applyPacket('item_registry', { itemstates: ['coal', 'charcoal', 'stick', 'torch'].map((name, index) => ({ name: 'minecraft:' + name, runtime_id: index + 1 })) })
  const ingredient = name => ({ type: 'valid', descriptor_type: 'name', name: 'minecraft:' + name, metadata: 0, count: 1 })
  crafting.applyPacket('crafting_data', { clear_recipes: true, shapeless_recipes: ['coal', 'charcoal'].map((fuel, index) => ({ recipe_id: 'torch_' + fuel, network_id: 100 + index, block: 'crafting_table', input: [ingredient(fuel), ingredient('stick')], output: [raw(4, 4, 0)] })) })
  const slots = Array.from({ length: 36 }, () => raw(0, 0, 0))
  slots[0] = raw(1, 16, 101); slots[1] = raw(2, 1, 102); slots[2] = raw(3, 17, 103)
  crafting.applyPacket('inventory_content', { window_id: 'inventory', input: slots })
  crafting.applyPacket('container_open', { window_id: 'inventory', window_type: 'inventory' })
  const materialLimits = { 'minecraft:coal': 0, 'minecraft:charcoal': 1, 'minecraft:stick': 1 }
  const preview = crafting.preview('torch', { materialLimits })
  assert.equal(preview.ready, true); assert.equal(preview.recipeId, 'torch_charcoal')
  assert.deepEqual(preview.materials.map(row => [row.name, row.count]), [['minecraft:charcoal', 1], ['minecraft:stick', 1]])
  const task = crafting.craft('torch', { materialLimits }), request = packets.at(-1).params.requests[0]
  assert.equal(request.actions.some(action => action.type_id === 'consume' && action.source.slot === 0), false)
  crafting.applyPacket('item_stack_response', { responses: [{ request_id: request.request_id, status: 'ok', containers: [{ slot_type: { container_id: 'hotbar_and_inventory' }, slots: [{ slot: 1, count: 0, item_stack_id: null }, { slot: 2, count: 16, item_stack_id: 103 }, { slot: 3, count: 4, item_stack_id: 104 }] }] }] })
  assert.equal((await task).phase, 'completed')
  assert.equal(crafting.rawItem(0).count, 16)
  assert.equal(crafting.preview('torch', { materialLimits }).ready, false)
})

test('house ports recompute a reservation after opening the crafting screen', async () => {
  let opened = false, clock = 0, received = 0
  const ports = createHousePorts({ getInventory: () => ({ known: true, items: [{ name: 'minecraft:stick', count: received }] }), getBlock: () => null, now: () => clock, sleep: async ms => { clock += ms }, operations: {
    crafting: { openInventory: async () => { opened = true }, craft: async (output, options) => { assert.deepEqual(options.materialLimits, {}); received = 4 }, closeContainer: () => {} }
  } })
  assert.equal(await ports.craft('minecraft:stick', 1, null, { materialLimits: () => opened ? {} : { 'minecraft:oak_planks': 2 } }), true)
})

test('actual furnace port collects leftovers without inserting protected input or fuel', async () => {
  const f = fixture({ cobblestone: 64, coal: 16 }), transfers = []
  let outputCount = 2, inputCount = 0, fuelCount = 0, clock = 0
  const put = (kind, slot, n) => {
    transfers.push([kind, n])
    const row = f.inventory.items.find(row => row.slot === slot)
    f.set(row.name.replace('minecraft:', ''), f.have(row.name.replace('minecraft:', '')) - n)
    if (kind === 'input') inputCount += n
    else fuelCount += n
  }
  const ports = createHousePorts({ getInventory: () => f.inventory, getBlock: () => null, now: () => clock, sleep: async ms => { clock += ms }, operations: {
    interactions: { openFurnace: async () => {} }, crafting: { closeContainer: () => {} }, furnace: {
      snapshot: () => ({ contentsKnown: true, slots: [{ slot: 0, name: 'minecraft:cobblestone', count: inputCount }, { slot: 1, name: 'minecraft:coal', count: fuelCount }, { slot: 2, name: 'minecraft:stone', count: outputCount }] }),
      putInput: async (slot, n) => put('input', slot, n), putFuel: async (slot, n) => put('fuel', slot, n),
      waitOutput: async () => { if (fuelCount > 0) { outputCount += inputCount; inputCount = 0; fuelCount-- } },
      takeOutput: async ({ count }) => { f.set('stone', f.have('stone') + count); outputCount -= count }
    }
  } })
  const limits = () => supplyView(f.ctx).materialLimits
  assert.equal(await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:cobblestone', 4, 'minecraft:coal', 1, 'minecraft:stone', { materialLimits: limits }), 2)
  assert.deepEqual(transfers, [])
  assert.equal(f.have('cobblestone'), 64); assert.equal(f.have('coal'), 16)
  f.set('cobblestone', 68); f.set('coal', 17)
  assert.equal(await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:cobblestone', 4, 'minecraft:coal', 1, 'minecraft:stone', { materialLimits: limits }), 4)
  assert.deepEqual(transfers, [['input', 4], ['fuel', 1]])
  assert.equal(f.have('cobblestone'), 64); assert.equal(f.have('coal'), 16)
})

// Live 2026-11-30 22:41-22:53 JST: 5 raw iron and 11 logs carried, no coal, the planks kept for the trapdoors; the
// smelt was planned with no fuel and nothing followed.
test('a smelt with no fuel the build may burn makes charcoal from logs first, and asks for logs when it has none', () => {
  const f = fixture({ raw_iron: 5, acacia_log: 8, birch_log: 3 })
  const out = plan(f.ctx, step('iron_ingot'), { amount: 3 })
  assert.equal(out.operation.kind, 'smelt')
  assert.equal(out.operation.output, 'minecraft:charcoal')
  assert.match(out.operation.input, /^minecraft:(?:acacia|birch)_log$/)
  assert.match(out.operation.fuel, /^minecraft:(?:acacia|birch)_log$/)
  assert.ok(out.operation.amount >= 1 && out.operation.fuelCount >= 1)
  const none = fixture({ raw_iron: 5 })
  const asked = plan(none.ctx, step('iron_ingot'), { amount: 3 }).operation
  assert.deepEqual([asked.kind, asked.name, asked.target >= 2], ['acquire', 'log', true], 'two logs over what is kept')
})

// Live 2026-12-01 01:46-02:50 JST: eight logs and thirteen planks carried, all of them the mine's travelling reserve, and
// the expansion's trapdoors asked for 22 logs.
test('the expansion\'s bundle is counted from everything carried; an ordinary batch still leaves the mine its reserve', () => {
  const f = fixture({ birch_log: 5, oak_log: 3, acacia_planks: 11, birch_planks: 2 })
  const trapdoor = { ...step('wooden_trapdoor'), nativeItem: 'minecraft:trapdoor' }
  const ordinary = plan(f.ctx, trapdoor, { minimum: 11, amount: 11 })
  assert.equal(ordinary.operation.kind, 'acquire', 'the reserve is the mine\'s for an ordinary batch')
  const bundle = plan(f.ctx, trapdoor, { minimum: 11, amount: 11, enclosureBundle: true })
  assert.equal(bundle.operation.kind, 'craft', JSON.stringify(bundle.operation))
  assert.equal(bundle.request ?? null, null)
})

// Live 2026-12-01 04:21-04:24 JST: mending the starter's door, the build gathered logs to 15, crafted planks and asked
// for logs again, with 8 logs and 33 planks carried and all of them the mine's reserve.
test('a step the build itself gathers for takes the carried wood; a look that does not gather leaves the reserve', () => {
  const f = fixture({ oak_log: 8, oak_planks: 20, birch_planks: 13 })
  const door = step('wooden_door')
  assert.equal(plan(f.ctx, door, { minimum: 1, amount: 1 }).operation.kind, 'acquire')
  const own = plan(f.ctx, door, { minimum: 1, amount: 1, allowGather: true })
  assert.equal(own.operation.kind, 'craft', JSON.stringify(own.operation))
  assert.equal(own.request ?? null, null)
})

// Live 2026-12-02 00:00-00:58 JST: 18 torches and 3 ladders carried, the mine's reserve 32 of each, and the bundle's 16
// torches asked for two logs again and again.
test('the expansion\'s bundle counts its torches and ladders from everything carried, too', () => {
  const f = fixture({ torch: 18, ladder: 5, stick: 25 })
  const torch = plan(f.ctx, step('torch'), { minimum: 16, amount: 16, enclosureBundle: true })
  assert.equal(torch.ready, true, JSON.stringify(torch.operation ?? null))
  assert.equal(torch.request ?? null, null)
  const ladder = plan(f.ctx, step('ladder'), { minimum: 5, amount: 5, enclosureBundle: true })
  assert.equal(ladder.ready, true, JSON.stringify(ladder.operation ?? null))
  const ordinary = plan(f.ctx, step('torch'), { minimum: 16, amount: 16 })
  assert.notEqual(ordinary.ready, true, 'an ordinary batch still leaves the mine its torches')
})

// Live 2026-12-02 00:06-01:31 JST: 308 cobblestone fetched for the bundle, 295-306 held a minute later, six trips.
test('a short cobblestone part of the bundle is asked for with room to spare, and is ready at its count as before', () => {
  const { bundleAmount, SLACK } = require('../src/modes/house/bundle-slack')
  const exact = { minimum: 308, amount: 308, enclosureBundle: true }, spare = { ...exact, amount: bundleAmount(step('cobblestone'), 308) }
  const short = fixture({ cobblestone: 295 })
  const a = plan(short.ctx, step('cobblestone'), exact), b = plan(short.ctx, step('cobblestone'), spare)
  assert.notEqual(b.ready, true)
  assert.equal(b.request.target - a.request.target, SLACK.cobblestone, JSON.stringify([a.request, b.request]))
  const full = fixture({ cobblestone: a.request.target })
  assert.equal(plan(full.ctx, step('cobblestone'), spare).ready, true, 'ready at the count, not at the count and the spare')
})

// Live 2026-12-02 07:45-07:50 JST: torch-12 was the one step in turn, 20 torches carried, 32 held back for the mine.
test('while the build is open nothing is held back for the mine; before it begins and after it is closed the reserve stands', () => {
  const open = fixture({ torch: 20, ladder: 6 })
  open.ctx.memory.early.waterguard = { starter: { ready: true, upgrade: { started: true, completed: false } } }
  assert.equal(plan(open.ctx, step('torch'), { minimum: 1, amount: 1 }).ready, true)
  assert.equal(plan(open.ctx, step('ladder'), { minimum: 5, amount: 5 }).ready, true)
  const before = fixture({ torch: 20 })
  before.ctx.memory.early.waterguard = { starter: { ready: true, upgrade: { started: false, completed: false } } }
  assert.notEqual(plan(before.ctx, step('torch'), { minimum: 1, amount: 1 }).ready, true)
  const closed = fixture({ torch: 20 })
  closed.ctx.memory.early.waterguard = { starter: { ready: true, upgrade: { started: true, completed: true } } }
  assert.notEqual(plan(closed.ctx, step('torch'), { minimum: 1, amount: 1 }).ready, true)
})

// Live 2026-12-24 15:24-16:00 JST, a new world: the starter's slab steps had "none" with 60 slabs carried (128 held back
// for a mine not yet begun), the cobblestone went into slabs that were still the mine's, and cobblestone was asked for
// to 94 (64 of it the mine's); 40 of the starter's 233 cells stood after eleven hours.
test('before the starter home first stands nothing is held back for the mine; once it stands the reserve does again', () => {
  const starter = ready => ({ starter: { version: 1, ready, owned: [], upgrade: { started: false, completed: false } } })
  const building = fixture({ cobblestone_slab: 60, cobblestone: 30, torch: 3, coal: 4 })
  building.ctx.memory.early.waterguard = starter(false)
  assert.equal(plan(building.ctx, step('cobblestone_slab'), { minimum: 1, amount: 60 }).ready, true)
  assert.equal(plan(building.ctx, step('cobblestone'), { minimum: 1, amount: 30 }).ready, true)
  assert.equal(plan(building.ctx, step('torch'), { minimum: 1, amount: 3 }).ready, true)
  // What is asked for is the starter's own need, with no mine share on top.
  const bare = fixture({})
  bare.ctx.memory.early.waterguard = starter(false)
  assert.deepEqual(plan(bare.ctx, step('cobblestone_slab'), { minimum: 1, amount: 60 }).request, { name: 'cobblestone', target: 30 })
  const kept = fixture({})
  kept.ctx.memory.early.waterguard = starter(true)
  assert.deepEqual(plan(kept.ctx, step('cobblestone_slab'), { minimum: 1, amount: 60 }).request, { name: 'cobblestone', target: RETAIN.cobblestone + 30 })
  // Once the starter stands (the mine's turn), the same bag keeps the reserve as before.
  const stands = fixture({ cobblestone_slab: 60, torch: 3 })
  stands.ctx.memory.early.waterguard = starter(true)
  assert.notEqual(plan(stands.ctx, step('cobblestone_slab'), { minimum: 1, amount: 1 }).ready, true)
  assert.notEqual(plan(stands.ctx, step('torch'), { minimum: 1, amount: 1 }).ready, true)
  // With no Waterguard record yet (the old house's builder), the reserve stands as before.
  const none = fixture({ cobblestone_slab: 60 })
  assert.notEqual(plan(none.ctx, step('cobblestone_slab'), { minimum: 1, amount: 1 }).ready, true)
})

// Live 2026-12-04 05:49-06:03 JST: slab/wall steps requested only 30-43 cobblestone above the 64 reserve (target 94/107),
// causing repeated 2-minute round trips to a mine chest holding 2112 cobblestone.
test('bulkCobblestone expands cobblestone acquisition to several stacks bounded by remaining stone need and free bag space', () => {
  const { bulkCobblestoneFor } = require('../src/modes/house/waterguard-runtime')
  const f = fixture({ cobblestone: 64 })
  const out = plan(f.ctx, step('cobblestone_slab'), { amount: 64, bulkCobblestone: 256 })
  assert.equal(out.ready, false)
  assert.deepEqual(out.request, { name: 'cobblestone', target: 64 + 256 })
  const slabs = Array.from({ length: 600 }, (_, i) => ({ id: `slab-${i}`, nativeItem: 'minecraft:cobblestone_slab' }))
  assert.equal(bulkCobblestoneFor(f.ctx, [], slabs, new Set()), 256, 'capped at 4 stacks when plenty of slots and need remain')
  // With 28 occupied slots (8 free, 2 above KEEP_SLOTS=6), only 128 extra cobblestone fits.
  const tight = fixture({ cobblestone: 64 })
  for (let i = 1; i < 28; i++) tight.inventory.items.push({ slot: i, name: 'minecraft:dirt', count: 1 })
  assert.equal(bulkCobblestoneFor(tight.ctx, [], slabs, new Set()), 128)
  // Small remaining need does not over-request.
  assert.equal(bulkCobblestoneFor(f.ctx, [], slabs.slice(0, 20), new Set()), 12)
})
