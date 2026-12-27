'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineGeometry } = require('../src/modes/mining/mine-geometry')
const { createMineSupplies } = require('../src/modes/mining/mine-supplies')

function fixture (plankCounts, extra = {}, storage = {}) {
  const plan = createMineGeometry({ scope: { profile: 'p', realmId: 'r', dimension: 'overworld' }, anchor: { x: 0, z: 0 }, surfaceY: 64, upperY: 16, lowerY: -54 })
  // The mine's own crafting table is carried (mine-table.js `kit`); its wood is given where a test needs the whole kit.
  const stock = { torch: 32, cobblestone_slab: 64, cobblestone: 64, ladder: 0, stick: 0, crafting_table: 1, ...extra }
  const inv = { known: true, items: Object.entries(stock).map(([name, count], slot) => ({ name: 'minecraft:' + name, count, slot })) }
  for (const count of plankCounts) inv.items.push({ name: 'minecraft:oak_planks', count, slot: inv.items.length })
  const calls = [], ctx = { getFeet: () => ({ x: 0.5, y: 64, z: 0.5 }), cancelled: () => false, memory: { early: { mine: { branch: { plan } } } }, supplies: { acquire: async (name, count) => { calls.push(['acquire', name, count]) } } }
  const actions = { inventory: () => inv, done: code => ({ status: 'completed', serverConfirmed: true, code }),
    block: p => {
      if (p.y === 64 && p.x === 3 && p.z === 0) return { known: true, name: 'minecraft:crafting_table', boundingBox: 'block' }
      if (p.y < 64) return { known: true, name: 'minecraft:chest', boundingBox: 'block' }
      if (p.x === 1 && p.z === 0 && p.y <= 65) return { known: true, name: 'minecraft:stone', boundingBox: 'block' }
      return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    },
    walk: async () => { calls.push(['walk to workbench']); return { status: 'blocked' } },
    house: { craft: async (name, times) => { calls.push(['craft', name, times]); inv.items.push({ name, count: times * 4, slot: inv.items.length }) }, why: () => null }
  }
  return { plan, calls, inv, ctx, actions, branch: ctx.memory.early.mine.branch, supplies: createMineSupplies(ctx, actions, storage) }
}

test('a knockback into a deep cave does not turn the optional table kit into a trip for logs', async () => {
  const f = fixture([], { ladder: 64 })
  f.ctx.runtime = { raw: () => ({ profile: 'p', realm: { id: 'r' }, dimension: 'overworld' }) }
  f.branch.shaft = { depth: 16, landings: { upper: true } }
  f.branch.progress = { upper: { cursor: 4 } }
  f.branch.segmentTask = { layer: 'upper', cursor: 4, stepId: 'upper:main:6' }
  const ensure = () => f.supplies.ensure(f.plan, { layer: 'upper' })
  f.ctx.getFeet = () => ({ x: 17.5, y: 13, z: 10.5 })
  assert.equal(require('../src/modes/mining/mine-location').mineLocation(f.ctx, f.branch).inside, false)
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  assert.deepEqual(f.calls, [])
  f.ctx.getFeet = () => ({ x: 17.5, y: 64, z: 10.5 })
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_IN_PROGRESS')
  assert.deepEqual(f.calls, [['acquire', 'log', 2]])
})

test('multi-batch ladder sticks reserve two planks per craft before crafting', async () => {
  const f = fixture([2])
  await f.supplies.ensure(f.plan, { layer: 'upper' })
  assert.deepEqual(f.calls, [['acquire', 'planks', 16]])
})

test('one cobblestone and thirty cobbled deepslate take the remaining fill from the mine instead of a surface trip', async t => {
  const { createMineWorld } = require('./helpers/branch-mine-world')
  const { requestMine } = require('../src/modes/mining/mine-controller')
  const w = createMineWorld(t)
  for (let i = 0; i < 30 && !w.branch.lobbyReady?.upper; i++) await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 5 })
  assert.ok(w.branch.lobbyReady.upper)
  for (const item of w.items.filter(row => row.name === 'minecraft:cobblestone')) item.count = 0
  w.give('cobblestone', 1)
  w.give('cobbled_deepslate', 30)
  const room = w.boxes.get('upper:cargo-0')
  room[0] = { slot: 0, name: 'minecraft:cobbled_deepslate', known: true, count: 50 }
  w.ctx.shared.playerChestMemory.seen.clear()
  const trips = [], before = w.climbs.length
  w.ctx.supplies.acquire = async (...request) => { trips.push(request); return { done: false } }
  const out = await w.ctx.minePorts.ensureSupplies(w.branch.plan, { layer: 'upper', request: w.branch.request })
  assert.equal(out.code, 'MINE_SUPPLIES_READY', JSON.stringify({ out, trips }))
  assert.deepEqual(trips, [])
  assert.equal(w.climbs.length, before)
  assert.equal(room[0].count, 17)
  assert.equal(w.items.filter(i => i.name === 'minecraft:cobbled_deepslate').reduce((n, i) => n + i.count, 0), 63)
})

test('an empty torch supply is not read again for every short section while the corridor still has light', async t => {
  const { createMineWorld } = require('./helpers/branch-mine-world')
  const { requestMine } = require('../src/modes/mining/mine-controller')
  const w = createMineWorld(t)
  for (let n = 0; n < 30 && !w.branch.lobbyReady?.upper; n++) {
    await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 4 })
  }
  assert.ok(w.branch.lobbyReady.upper)
  const torch = w.items.find(i => i.name === 'minecraft:torch')
  torch.count = 6
  const ensure = () => w.ctx.minePorts.ensureSupplies(w.branch.plan, { layer: 'upper', request: w.branch.request })
  const before = w.opened.length
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  const after = w.opened.length
  assert.ok(after > before)
  torch.count = 5
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  assert.equal(w.opened.length, after)
  w.branch.storage.lastDeposit = { revision: 99 }
  await ensure()
  assert.ok(w.opened.length > after)
})

test('a full inventory makes the largest confirmed partial stick batch before seeking more planks', async () => {
  const f = fixture([4, 4, 1], { ladder: 1, stick: 18 })
  for (let slot = f.inv.items.length; slot < 36; slot++) f.inv.items.push({ slot, name: 'minecraft:torch', count: 1 })
  const checked = []
  f.ctx.operations = { crafting: { preview: (output, { times }) => {
    assert.equal(output, 'minecraft:stick')
    checked.push(times)
    return { ready: times === 3 }
  } } }
  await f.supplies.ensure(f.plan, { layer: 'upper' })
  assert.deepEqual(checked, [4, 3])
  assert.deepEqual(f.calls, [['craft', 'minecraft:stick', 3]])
})

test('split plank stacks satisfy the recipe without an endless acquire-already-held loop', async () => {
  const f = fixture([1, 15])
  await f.supplies.ensure(f.plan, { layer: 'upper' })
  assert.deepEqual(f.calls, [['craft', 'minecraft:stick', 8]])
})

test('supply reserves do not cause a surface round trip after every completed short corridor', async () => {
  const f = fixture([], { ladder: 64, torch: 12, cobblestone_slab: 30, cobblestone: 32, stick: 16 })
  assert.equal((await f.supplies.ensure(f.plan, { layer: 'upper' })).serverConfirmed, true)
  assert.deepEqual(f.calls, [])
})

test('a started cobblestone refill keeps its target until confirmed inventory reaches it', async () => {
  const f = fixture([], { ladder: 64, cobblestone: 31, stick: 16 })
  f.branch.shaft = { depth: f.plan.shaft.topY - 2, landings: {} }
  const stack = f.inv.items.find(item => item.name === 'minecraft:cobblestone')
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_IN_PROGRESS')
  stack.count = 32
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_IN_PROGRESS')
  stack.count = 64
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_READY')
  stack.count = 60
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_READY')
  assert.deepEqual(f.calls, [['acquire', 'cobblestone', 64], ['acquire', 'cobblestone', 64]])
})

test('a confirmed home withdrawal has to finish the remaining preparation before construction', async () => {
  const f = fixture([], { ladder: 0 }, { takeHome: async target => {
    assert.ok(target.ladder > 24)
    return { status: 'completed', code: 'KIT_TAKEN', evidence: { serverConfirmed: true }, progress: { confirmedTransferred: 24 } }
  } })
  const result = await f.supplies.ensure(f.plan, { layer: 'lower' })
  assert.equal(result.code, 'MINE_HOME_SUPPLIES_RECEIVED')
  assert.equal(result.status, 'blocked')
  assert.deepEqual(f.calls, [])
})

test('confirmed partial fuel is used for torches before another gathering trip', async () => {
  const f = fixture([], { torch: 7, charcoal: 3, stick: 9 })
  const marks = []
  f.ctx.goal = { mark: (...args) => { marks.push(args) } }
  const result = await f.supplies.ensure(f.plan, { layer: 'lower' })
  assert.deepEqual(f.calls, [['craft', 'minecraft:torch', 3]])
  assert.equal(result.code, 'MINE_SUPPLIES_CRAFTED')
  assert.equal(f.branch.refillTorches, true)
  assert.deepEqual(marks, [['mine:torch-refill', -7, 1], ['mine:torch-refill', -19, 1]])
})

test('the mine torch cook tops up the plank stack before loading eight logs, or limits a short load', async () => {
  const kitchen = (logs, planks) => {
    const f = fixture([planks], { torch: 1, stick: 11, oak_log: logs })
    const block = f.actions.block
    f.actions.block = p => p.x === 0 && p.y === 64 && p.z === 1
      ? { known: true, name: 'minecraft:furnace', boundingBox: 'block' } : block(p)
    const stack = name => f.inv.items.find(row => row.name === name)
    f.actions.house.craft = async (name, n) => {
      f.calls.push(['craft', name, n])
      stack('minecraft:oak_log').count -= n
      stack(name).count += 4 * n
    }
    f.actions.house.smelt = async (at, input, n, fuel, max, output) => {
      f.calls.push(['smelt', input, n, fuel, output])
      assert.ok(stack(input).count >= n)
      assert.ok(Math.min(stack(fuel).count, max) * 1.5 >= n)
      stack(input).count -= n
      stack(fuel).count -= Math.ceil(n / 1.5)
      f.inv.items.push({ slot: f.inv.items.length, name: output, count: n })
      return n
    }
    return f
  }
  const full = kitchen(13, 4)
  await full.supplies.ensure(full.plan, { layer: 'lower' })
  assert.deepEqual(full.calls, [['craft', 'minecraft:oak_planks', 1]])
  await full.supplies.ensure(full.plan, { layer: 'lower' })
  assert.deepEqual(full.calls[1], ['smelt', 'minecraft:oak_log', 8, 'minecraft:oak_planks', 'minecraft:charcoal'])
  assert.equal(full.inv.items.find(row => row.name === 'minecraft:oak_log').count, 4)
  const short = kitchen(4, 2)
  await short.supplies.ensure(short.plan, { layer: 'lower' })
  assert.deepEqual(short.calls, [['smelt', 'minecraft:oak_log', 3, 'minecraft:oak_planks', 'minecraft:charcoal']])
})

test('initial preparation can proceed once the construction reserve is met', async () => {
  const f = fixture([], { ladder: 64, cobblestone: 31, stick: 16 })
  const stack = f.inv.items.find(item => item.name === 'minecraft:cobblestone')
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_IN_PROGRESS')
  stack.count = 32
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_READY')
  assert.deepEqual(f.calls, [['acquire', 'cobblestone', 64]])
})

test('a first lower-layer request budgets the still-unbuilt upper shaft as well', async () => {
  const f = fixture([], { ladder: 72 })
  const out = await f.supplies.ensure(f.plan, { layer: 'lower' })
  assert.notEqual(out.code, 'MINE_SUPPLIES_READY')
  assert.deepEqual(f.calls, [['acquire', 'planks', 16]])
})


test('a lower-layer trip budgets both unfinished rooms and excludes already received upper chests', () => {
  const { supplyNeeds } = require('../src/modes/mining/mine-needs')
  const f = fixture([], { chest: 4 })
  const [upper, lower] = f.plan.storage.map(room => room.pairs.flatMap(pair => pair.positions))
  const empty = () => ({ known: true, name: 'minecraft:air' })
  assert.equal(supplyNeeds(f.plan, 'lower', { inventory: f.inv, getBlock: empty }).chest, upper.length + lower.length)
  assert.equal(supplyNeeds(f.plan, 'upper', { inventory: f.inv, getBlock: empty }).chest, upper.length)
  const upperStanding = p => upper.some(cell => cell.x === p.x && cell.y === p.y && cell.z === p.z)
    ? { known: true, name: 'minecraft:chest' } : empty()
  assert.equal(supplyNeeds(f.plan, 'lower', { inventory: f.inv, getBlock: upperStanding }).chest, lower.length)
})


test('carried cobbled deepslate counts for supports and makes the floor slabs when no cobblestone is spare', async () => {
  const { supplyNeeds } = require('../src/modes/mining/mine-needs')
  const stocked = fixture([], { cobblestone: 29, cobbled_deepslate: 35 })
  const block = () => ({ known: true, name: 'minecraft:stone' })
  const needs = supplyNeeds(stocked.plan, 'lower', { inventory: stocked.inv, getBlock: block, refillCobblestone: true })
  assert.equal(needs.cobbled_deepslate, 35)
  assert.equal(needs.cobblestone, 29)

  const slabs = fixture([], { ladder: 64, cobblestone: 0, cobbled_deepslate: 64, cobblestone_slab: 0 })
  await slabs.supplies.ensure(slabs.plan)
  // Live 2026-12-05 01:17-01:43 JST: four climbs for 24 cobblestone with cobbled deepslate in the bag.
  assert.equal(slabs.calls.some(call => call[0] === 'acquire' && call[1] === 'cobblestone'), false, JSON.stringify(slabs.calls))
})


test('a received final rung removes the ladder reserve from an unfinished landing', () => {
  const { supplyNeeds } = require('../src/modes/mining/mine-needs')
  const f = fixture([], { ladder: 3 })
  const { ladder, bottomY, topY } = f.plan.shaft
  const received = missing => p => p.x === ladder.x && p.z === ladder.z && p.y >= bottomY && p.y <= topY && p.y !== missing
    ? { known: true, name: 'minecraft:ladder' } : { known: true, name: 'minecraft:stone' }
  assert.equal(supplyNeeds(f.plan, 'lower', { inventory: f.inv, getBlock: received(bottomY) }).ladder, 2)
  assert.equal(supplyNeeds(f.plan, 'lower', { inventory: f.inv, getBlock: received(null) }).ladder, 0)
})

// Live 2026-12-05 01:24-01:27 JST: 「cobblestone 22/24」 for eight slab batches, and the Bot walked the house for surface
// stone with no way to it. The cobblestone in hand makes seven batches first.
test('slab crafting uses the batches the carried cobblestone makes before gathering more', async () => {
  const slabs = fixture([], { ladder: 64, cobblestone: 22, cobbled_deepslate: 64, cobblestone_slab: 0 })
  await slabs.supplies.ensure(slabs.plan)
  assert.equal(slabs.calls.some(call => call[0] === 'acquire' && call[1] === 'cobblestone'), false, JSON.stringify(slabs.calls))
})

test('a full stack retrieved at the mine is enough for both floor slabs and the three-quarter carry reserve', async () => {
  const f = fixture([], { ladder: 64, cobblestone: 64, cobblestone_slab: 0 })
  f.branch.refillCobblestone = true
  f.ctx.getFeet = () => ({ x: 2.5, y: 64, z: 0.5 })
  await createMineSupplies(f.ctx, f.actions, {}).ensure(f.plan)
  assert.deepEqual(f.calls, [['craft', 'minecraft:cobblestone_slab', 5]])
})

test('a bottom cobbled deepslate slab is a mine floor, and either slab counts toward the floor supply', () => {
  const { bottomSlab, slabHeld, slabName } = require('../src/modes/mining/mine-observed')
  const slab = name => ({ known: true, name, boundingBox: 'block', extra: [], properties: { 'minecraft:vertical_half': 'bottom' } })
  assert.equal(bottomSlab(slab('minecraft:cobbled_deepslate_slab')), true)
  assert.equal(bottomSlab(slab('minecraft:cobblestone_slab')), true)
  assert.equal(require('../src/common/cobblestone-slab').bottomCobblestoneSlab(slab('minecraft:cobbled_deepslate_slab')), true)
  const inv = { known: true, items: [{ name: 'minecraft:cobbled_deepslate_slab', count: 12, slot: 0 }, { name: 'minecraft:cobblestone_slab', count: 3, slot: 1 }] }
  assert.equal(slabHeld(inv), 15)
  assert.equal(slabName(inv), 'cobblestone_slab')
  assert.equal(slabName({ known: true, items: [inv.items[0]] }), 'cobbled_deepslate_slab')
})

// Live 2026-12-11 19:57-20:05 JST: 55/64 cobblestone and a long trip up a mountain for the nine left.
test('three quarters of a cobblestone refill go into the mine; less keeps gathering', async () => {
  const f = fixture([], { ladder: 64, cobblestone: 31, stick: 16 })
  f.branch.shaft = { depth: f.plan.shaft.topY - 2, landings: {} }
  const stack = f.inv.items.find(item => item.name === 'minecraft:cobblestone')
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_IN_PROGRESS')
  stack.count = 47
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_IN_PROGRESS')
  stack.count = 55
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_READY')
  assert.equal(f.branch.refillCobblestone, undefined)
  assert.deepEqual(f.calls, [['acquire', 'cobblestone', 64], ['acquire', 'cobblestone', 64]])
})

// Live 2026-12-25 12:34-12:44 and 12:54-13:04 JST (Y24, the first nights with the wall table, mine-table.js): the Bot had
// gone down with no table and no wood (the torch refill burnt the last logs to charcoal at 12:24), so the corridor's
// slabs, then a stone pickaxe (「planks 0/2 ← log 0/1」), waited for the morning in the mine.
test('a long Nether refit takes handles and torch wood before checking underground stock, without going back up for it', async () => {
  const f = fixture([], { ladder: 64, torch: 7, raw_iron: 4 })
  const activities = []
  f.ctx.activity = reason => activities.push(reason)
  f.ctx.shared = { expeditionStarterOnly: true }
  f.ctx.memory.stage = 'nether'
  f.ctx.memory.nether = { roundTrip: true }
  f.branch.request = { resource: 'raw_iron', requester: 'nether', targetHeld: 24, layer: 'upper' }
  f.branch.shaft = { depth: f.plan.layers[0].y, landings: { upper: true } }
  f.branch.lobbyReady = { upper: true }
  const check = () => f.supplies.refitKit(f.branch)
  assert.equal((await check()).code, 'MINE_SUPPLIES_IN_PROGRESS')
  assert.deepEqual(f.calls, [['acquire', 'log', 3]])
  assert.match(activities.at(-1), /原木を集めています（0\/3本）/)
  assert.equal(f.ctx.mineSupplyWork, undefined)
  f.inv.items.push({ name: 'minecraft:oak_log', count: 3, slot: f.inv.items.length })
  assert.equal(await check(), null)
  f.inv.items.pop()
  f.ctx.runtime = { raw: () => ({ profile: 'p', realm: { id: 'r' }, dimension: 'overworld' }) }
  f.ctx.getFeet = () => ({ ...f.plan.shaft.ladder, y: f.plan.layers[0].y + 3 })
  assert.equal(await check(), null)
  assert.equal(f.calls.length, 1)
})

test('a surveyed short iron approach with a working pick needs no detour for reserve workshop lumber', async () => {
  const { mineSteps } = require('../src/modes/mining/mine-geometry')
  const f = fixture([4], { ladder: 64, stick: 8, torch: 8, stone_pickaxe: 1, crafting_table: 0 })
  const pick = f.inv.items.find(i => i.name === 'minecraft:stone_pickaxe')
  Object.assign(pick, { durabilityKnown: true, durabilityRemaining: 131 })
  f.ctx.shared = { expeditionStarterOnly: true }
  f.ctx.memory.stage = 'nether'
  const layer = 'upper'
  const steps = mineSteps(f.plan, { layer }), cursor = steps.findIndex(s => s.kind === 'branch')
  const end = steps[cursor + 1]
  f.plan.layers[0].oreRoute = { resource: 'raw_iron', followUps: [{ start: cursor, ends: { [end.segmentId]: end.offset } }] }
  Object.assign(f.branch, { request: { resource: 'raw_iron', requester: 'nether', targetHeld: 1, layer },
    progress: { upper: { cursor } }, lobbyReady: { upper: true }, refillTorches: true })
  const ensure = () => f.supplies.ensure(f.plan, { layer })
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  assert.equal(f.branch.refillTorches, undefined)
  assert.deepEqual(f.calls, [])
  pick.durabilityRemaining = 2
  assert.notEqual((await ensure()).code, 'MINE_SUPPLIES_READY', 'a pick about to break still needs the normal kit')
  pick.durabilityRemaining = 131
  f.branch.progress.upper.cursor = cursor + 2
  assert.notEqual((await ensure()).code, 'MINE_SUPPLIES_READY', 'an old survey cannot skip the kit')
})

test('a long iron order budgets the next torch refill separately from stone pick handles, on the way down only', async () => {
  const f = fixture([], { ladder: 64, oak_log: 1, stick: 9, torch: 8, raw_iron: 3 })
  f.ctx.shared = { expeditionStarterOnly: true }
  f.branch.request = { resource: 'raw_iron', requester: 'nether', targetHeld: 24, layer: 'upper' }
  const ensure = () => f.supplies.ensure(f.plan, { layer: 'upper' })
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_IN_PROGRESS')
  assert.deepEqual(f.calls, [['acquire', 'log', 2]])
  const item = name => f.inv.items.find(i => i.name === 'minecraft:' + name)
  item('oak_log').count = 2
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  item('oak_log').count = 1
  item('torch').count = 32
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  item('torch').count = 8
  item('raw_iron').count = 22
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  item('raw_iron').count = 3
  f.ctx.runtime = { raw: () => ({ profile: 'p', realm: { id: 'r' }, dimension: 'overworld' }) }
  f.branch.shaft = { depth: f.plan.layers[0].y }
  f.ctx.getFeet = () => ({ ...f.plan.shaft.ladder, y: f.plan.layers[0].y + 3 })
  assert.ok(require('../src/modes/mining/mine-location').insideMine(f.ctx, f.branch))
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  assert.equal(f.calls.length, 1)
})

test('a long refit credits usable rock picks when the last spare handle would otherwise need a new tree', async () => {
  const f = fixture([2], { torch: 7, ladder: 64, oak_log: 1, stick: 10, stone_pickaxe: 1 })
  f.ctx.shared = { expeditionStarterOnly: true }
  f.ctx.memory.stage = 'nether'
  f.branch.request = { resource: 'raw_iron', requester: 'nether', targetHeld: 20, layer: 'upper' }
  f.branch.lobbyReady = { upper: true }
  f.branch.refillTorches = true
  const table = require('../src/modes/mining/mine-table').createMineTable(f.ctx, f.actions)
  const tool = f.inv.items.find(i => i.name === 'minecraft:stone_pickaxe')
  assert.equal(table.kit()?.name, 'log', 'unknown wear is not a pick reserve')
  Object.assign(tool, { durabilityKnown: true, durabilityRemaining: 103 })
  assert.equal(table.kit(), null)
  assert.equal((await f.supplies.ensure(f.plan, { layer: 'upper' })).code, 'MINE_SUPPLIES_READY')
  assert.deepEqual(f.calls, [])
  tool.durabilityRemaining = 2
  assert.equal(table.kit()?.name, 'log')
})

for (const stage of ['early', 'stronghold']) test(`the diamond kit leaves planks for another chest pair even when the bag already has sticks (${stage})`, () => {
  const f = fixture([], { oak_log: 3, stick: 20, crafting_table: 1 })
  f.ctx.shared = { expeditionStarterOnly: true }
  f.branch.request = { resource: 'diamond', requester: stage, layer: 'lower' }
  const table = require('../src/modes/mining/mine-table').createMineTable(f.ctx, f.actions)
  assert.deepEqual(table.kit(), { name: 'log', amount: 4 })
  f.inv.items.find(i => i.name === 'minecraft:oak_log').count = 4
  assert.equal(table.kit(), null)
  f.inv.items.find(i => i.name === 'minecraft:stick').count = 0
  assert.deepEqual(table.kit(), { name: 'log', amount: 6 })
  f.branch.request.resource = 'raw_iron'
  assert.equal(table.kit(), null)
})

test('on the way down the mine takes its crafting table and two logs of wood, asked for four minutes at most', async () => {
  const { KIT_MS, KIT_REST_MS } = require('../src/modes/mining/mine-table')
  const f = fixture([], { ladder: 64, crafting_table: 0 })
  let clock = 1e6
  const lines = []
  Object.assign(f.ctx, { now: () => clock, log: line => lines.push(line) })
  const give = (name, n) => f.inv.items.push({ name: 'minecraft:' + name, count: n, slot: f.inv.items.length })
  // Everything else is carried: the wood first, for the table and the eight planks beyond it.
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_IN_PROGRESS')
  assert.deepEqual(f.calls, [['acquire', 'log', 3]])
  give('oak_log', 3)
  clock += 60000
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_IN_PROGRESS')
  assert.deepEqual(f.calls.at(-1), ['acquire', 'crafting_table', 1])
  // The table made of one log: the two left are the kit's wood, and the way down is ready.
  f.inv.items.find(item => item.name === 'minecraft:oak_log').count = 2
  give('crafting_table', 1)
  clock += 60000
  assert.equal((await f.supplies.ensure(f.plan)).code, 'MINE_SUPPLIES_READY')
  assert.equal(f.calls.length, 2)
  // Sticks count as wood too (two a plank).
  const s = fixture([], { ladder: 64, stick: 16 })
  assert.equal((await s.supplies.ensure(s.plan)).code, 'MINE_SUPPLIES_READY')
  assert.deepEqual(s.calls, [])

  // Not got within KIT_MS of asking: let go for KIT_REST_MS, said once, and the way down goes on without it.
  const g = fixture([], { ladder: 64, crafting_table: 0 })
  const said = []
  Object.assign(g.ctx, { now: () => clock, log: line => said.push(line) })
  for (let waited = 0; waited < KIT_MS; waited += 30000) {
    assert.equal((await g.supplies.ensure(g.plan)).code, 'MINE_SUPPLIES_IN_PROGRESS')
    clock += 30000
  }
  assert.equal((await g.supplies.ensure(g.plan)).code, 'MINE_SUPPLIES_READY')
  assert.deepEqual(said, ['採掘場: 坑道で使う作業台と木材を 4 分で用意できなかったため、30 分は持たずに採掘場へ下ります'])
  clock += KIT_REST_MS - 1000
  assert.equal((await g.supplies.ensure(g.plan)).code, 'MINE_SUPPLIES_READY')
  clock += 2000
  assert.equal((await g.supplies.ensure(g.plan)).code, 'MINE_SUPPLIES_IN_PROGRESS', 'asked again after the rest')
  // The four minutes count from the first ask, also when one ask (a walk to a tree) took longer than a minute; a way down
  // begun after a gap of more than a minute from the end of the last ask has its own four minutes.
  const h = fixture([], { ladder: 64, crafting_table: 0 })
  Object.assign(h.ctx, { now: () => clock })
  h.ctx.supplies.acquire = async (name, count) => { h.calls.push(['acquire', name, count]); clock += 100000 }
  await h.supplies.ensure(h.plan)
  await h.supplies.ensure(h.plan)
  await h.supplies.ensure(h.plan)
  assert.equal(h.calls.length, 3)
  assert.equal((await h.supplies.ensure(h.plan)).code, 'MINE_SUPPLIES_READY', 'five minutes of long asks end the look')
  const k = fixture([], { ladder: 64, crafting_table: 0 })
  Object.assign(k.ctx, { now: () => clock })
  await k.supplies.ensure(k.plan)
  clock += 3 * 60000
  await k.supplies.ensure(k.plan)
  clock += 2 * 60000
  assert.equal((await k.supplies.ensure(k.plan)).code, 'MINE_SUPPLIES_IN_PROGRESS', 'a new look after the gap')
})
