'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { furnaceWorkServer } = require('./helpers/furnace-work-server')
const { serviceHomeFurnaces, homeFurnaces, furnaceWorkPending } = require('../src/modes/house/house-furnace-work')
const { prepareHomeIron } = require('../src/modes/dragon-home-iron')
const { ensureWaterguardMaterial } = require('../src/modes/house/waterguard-supply')
const { runWaterguard, progressOf } = require('../src/modes/house/waterguard-runtime')
const { liveScope } = require('../src/modes/house/waterguard-journal')
const model = require('../src/modes/house/waterguard-blueprint')
const { received } = require('./helpers/waterguard-world')

const iron = targetHeld => ({ input: 'minecraft:raw_iron', output: 'minecraft:iron_ingot', targetHeld, fuel: 'minecraft:coal' })
const visit = (f, request = iron(24)) => serviceHomeFurnaces(f.ctx, request, { approach: async () => true })

test('a deep diamond return tops up a short torch reserve only near a usable home furnace with all parts and spare logs', () => {
  const { shouldRefillAtHome } = require('../src/modes/mining/mine-charcoal')
  const f = furnaceWorkServer({ oak_log: 12, torch: 11 })
  f.ctx.shared.expeditionStarterOnly = true
  const branch = { request: { resource: 'diamond', requester: 'early', layer: 'lower' },
    plan: { shaft: { topY: 90 }, layers: [{ id: 'lower', y: -19 }] } }
  const bag = () => ({ ...f.ctx.getInventory(), items: [...f.ctx.getInventory().items, { slot: 35, name: 'minecraft:stick', count: 8 }] })
  assert.equal(shouldRefillAtHome(f.ctx, branch, bag()), true)
  assert.equal(shouldRefillAtHome(f.ctx, branch, f.ctx.getInventory()), false)
  const short = bag()
  short.items.find(i => i.name.endsWith('_log')).count = 10
  assert.equal(shouldRefillAtHome(f.ctx, branch, short), false)
  const far = { ...f.ctx, getFeet: () => ({ x: 50, y: -19, z: 20 }) }
  assert.equal(shouldRefillAtHome(far, branch, bag()), false)
})

test('parallel charcoal for a deep diamond trip keeps four logs for the next cargo pair', async () => {
  const { mineCharcoal } = require('../src/modes/mining/mine-charcoal')
  const f = furnaceWorkServer({ oak_log: 14, oak_planks: 8 })
  f.ctx.shared.expeditionStarterOnly = true
  const branch = { plan: { id: 'deep' }, request: { resource: 'diamond', requester: 'early' }, refillTorches: true }
  f.ctx.memory.early.mine = { branch }
  const out = await mineCharcoal(f.ctx, { inventory: f.ctx.getInventory, house: f.ctx.house }, 6)
  assert.equal(out.code, 'MINE_CHARCOAL_COOKING')
  assert.equal(f.held('oak_log'), 4)
  assert.deepEqual([...f.ovens.values()].map(oven => oven.slots[0].count), [8, 2, 0])
})

test('a torch refill at the house makes reserve charcoal in parallel only with spare carried wood', async () => {
  const { mineCharcoal } = require('../src/modes/mining/mine-charcoal')
  const f = furnaceWorkServer({ oak_log: 19, oak_planks: 8 })
  f.ctx.shared.expeditionStarterOnly = true
  const branch = { plan: { id: 'new' }, refillTorches: true }
  f.ctx.memory.early.mine = { branch }
  const actions = { inventory: f.ctx.getInventory, house: f.ctx.house }
  const run = () => mineCharcoal(f.ctx, actions, 7)
  const start = await run()
  assert.equal(start.code, 'MINE_CHARCOAL_COOKING')
  assert.deepEqual([...f.ovens.values()].map(oven => oven.slots[0].count), [8, 3, 0])
  assert.equal(f.held('charcoal'), 0)
  assert.equal(f.held('oak_log'), 8)
  assert.equal(f.held('oak_planks'), 0)
  const sent = f.requests.length
  const during = await require('../src/modes/dragon-home-iron').prepareTripIron(f.ctx, 19, { held: f.held, house: f.ctx.house, acquire: f.ctx.supplies.acquire })
  assert.match(during?.reason ?? '', /木炭/, 'the changed iron order cannot send the bot down before fetching fuel')
  assert.equal(during.result?.retry?.kind, 'time')
  assert.equal((await run()).code, 'MINE_CHARCOAL_COOKING')
  assert.equal(f.requests.length, sent)
  f.cooked('charcoal')
  assert.equal(await run(), null)
  assert.equal(f.held('charcoal'), 11)
  assert.equal(f.acquired.length, 0)
  assert.equal(branch.refillTorches, true, 'only torch receipts complete the refill')
})

test('two leftover planks are topped up at home from carried logs before a paired charcoal load', async () => {
  const { mineCharcoal } = require('../src/modes/mining/mine-charcoal')
  const f = furnaceWorkServer({ oak_log: 18, oak_planks: 2 })
  f.ctx.shared.expeditionStarterOnly = true
  f.ctx.memory.early.mine = { branch: { plan: { id: 'new' }, refillTorches: true } }
  const house = { ...f.ctx.house, craft: async (name, times) => {
    assert.equal(name, 'minecraft:oak_planks')
    assert.equal(times, 2)
    f.set('oak_log', 16)
    f.set('oak_planks', 10)
    f.receiveInventory()
    return true
  } }
  const run = () => mineCharcoal(f.ctx, { inventory: f.ctx.getInventory, house }, 7)
  assert.equal((await run()).code, 'MINE_CHARCOAL_COOKING')
  assert.deepEqual([...f.ovens.values()].map(oven => oven.slots[0].count), [8, 5, 0])
  assert.equal(f.held('oak_log'), 3)
  assert.equal(f.held('charcoal'), 0)
  assert.equal(f.acquired.length, 0)
})

test('a resumed iron order collects the other ovens’ charcoal before buying more logs or revisiting mine stock', async () => {
  const { mineCharcoal } = require('../src/modes/mining/mine-charcoal')
  const f = furnaceWorkServer({ oak_log: 19, oak_planks: 8 })
  f.ctx.shared.expeditionStarterOnly = true
  f.ctx.memory.early.mine = { branch: { plan: { id: 'new' }, refillTorches: true } }
  await mineCharcoal(f.ctx, { inventory: f.ctx.getInventory, house: f.ctx.house }, 7)
  delete f.ctx.shared.mineCharcoal
  f.cooked('charcoal')
  const qty = f.requests.length
  await require('../src/modes/dragon-home-iron').prepareTripIron(f.ctx, 19, { held: f.held, house: f.ctx.house, acquire: f.ctx.supplies.acquire })
  assert.equal(f.held('charcoal'), 11)
  assert.deepEqual(f.requests.slice(qty).map(q => q.kind), ['take', 'take'])
  assert.equal(f.acquired.length, 0)
})

test('reserve charcoal never starts a wood trip or takes the deep mine away from its work', async () => {
  const { mineCharcoal } = require('../src/modes/mining/mine-charcoal')
  for (const deep of [false, true]) {
    const f = furnaceWorkServer({ oak_log: deep ? 32 : 9, oak_planks: 16 })
    f.ctx.shared.expeditionStarterOnly = true
    f.ctx.memory.early.mine = { branch: { plan: { id: 'new' }, refillTorches: true } }
    if (deep) f.ctx.getFeet = () => ({ x: 103, y: 12, z: 109 })
    assert.equal(await mineCharcoal(f.ctx, { inventory: f.ctx.getInventory, house: f.ctx.house }, 7), null)
    assert.equal(f.requests.length, 0)
    assert.equal(f.acquired.length, 0)
  }
})

test('the first armor load is smelted on a home visit, with an unfinished mine and incomplete inventory left alone', async () => {
  const { prepareTripIron } = require('../src/modes/dragon-home-iron')
  const f = furnaceWorkServer({ raw_iron: 8, charcoal: 1 })
  const run = () => prepareTripIron(f.ctx, 25, { held: f.held, house: f.ctx.house, acquire: f.ctx.supplies.acquire })
  const mine = f.ctx.memory.early.mine = { branch: { segmentTask: { stepId: 'busy' } } }
  assert.equal(await run(), null)
  delete mine.branch.segmentTask
  f.ctx.shared.inventoryUncertain = true
  assert.equal(await run(), null)
  f.ctx.shared.inventoryUncertain = false
  const started = await run()
  assert.equal(started.done, false)
  assert.equal(started.result?.retry?.kind, 'time')
  assert.equal(f.held('raw_iron'), 0)
  assert.equal(f.held('iron_ingot'), 0)
  assert.deepEqual(f.requests.map(q => q.kind), ['input', 'fuel'])
  f.cooked()
  assert.equal((await run()).done, false, 'the parent equipment order is still open')
  assert.equal(f.held('iron_ingot'), 8)
  assert.equal(await run(), null)
  assert.equal(f.acquired.length, 0)
})

test('the ore reservation is valid only for the same world and kitchen', async () => {
  const { reservedOutput } = require('../src/modes/house/house-furnace-work')
  const f = furnaceWorkServer({ raw_iron: 5, coal: 1 })
  await visit(f, iron(5))
  const work = f.ctx.memory.early.furnaceWork, amount = () => reservedOutput(f.ctx, 'minecraft:iron_ingot')
  assert.equal(amount(), 5)
  const old = work.scope
  work.scope = { ...old, realmId: 'changed' }
  assert.equal(amount(), 0)
  work.scope = old
  work.ovens[0].at.x += 1
  assert.equal(amount(), 0)
  assert.equal(f.held('iron_ingot'), 0)
})

test('a Nether iron inspection stays at home and never uses an unreceived furnace as stock', async () => {
  const f = furnaceWorkServer()
  f.ctx.memory.stage = 'nether'
  f.ctx.memory.nether = { roundTrip: true }
  f.ctx.shared.expeditionStarterOnly = true
  const run = () => require('../src/modes/dragon-home-iron').prepareTripIron(f.ctx, 2, { held: f.held, house: f.ctx.house, acquire: f.ctx.supplies.acquire })
  const feet = f.ctx.getFeet
  f.ctx.getFeet = () => ({ ...feet(), y: 14 })
  assert.equal(await run(), null)
  assert.deepEqual(f.opens, [])
  f.ctx.getFeet = feet
  f.known(false)
  await run()
  assert.deepEqual(f.requests, [])
  assert.equal(f.held('iron_ingot'), 0)
  f.known(true)
  f.receiveInventory()
  assert.equal(await run(), null)
  assert.ok(f.opens.length >= 3)
  const n = f.opens.length
  assert.equal(await run(), null)
  assert.equal(f.opens.length, n, 'an unchanged empty bank does not monopolize the next dispatch')
})

test('an iron trip arriving at the furnace from outside on the same step distributes its load before crafting', async () => {
  const f = furnaceWorkServer({ raw_iron: 20, iron_ingot: 4, coal: 8 })
  const { ctx } = f
  Object.assign(ctx.memory, { stage: 'nether', nether: { roundTrip: true },
    recovery: { rearm: true, lootChecked: true, gather: { name: 'iron_chestplate', count: 1 } } })
  ctx.shared.expeditionStarterOnly = true
  ctx.minePorts = {}
  const base = ctx.shared.playerHouse.origin, feet = ctx.getFeet
  let outside = true
  ctx.getFeet = () => outside ? { x: base.x - 1.5, y: base.y + 1, z: base.z + 9.5 } : feet()
  for (const key of ['approach', 'walk']) {
    const move = ctx.hands[key]
    ctx.hands[key] = async (...args) => { outside = false; return move(...args) }
  }
  const supplies = require('../src/modes/dragon-supplies').createDragonSupplies(ctx)
  const out = await supplies.acquire('iron_ingot', 24)
  assert.equal(out.done, false)
  assert.equal(out.result?.code, 'KIT_IRON_COOKING')
  assert.equal(f.held('iron_ingot'), 4)
  assert.deepEqual([...f.ovens.values()].map(o => o.slots[0].count), [8, 8, 4])
  assert.equal(f.held('raw_iron'), 0)
  f.cooked()
  await supplies.acquire('iron_ingot', 24)
  assert.equal(f.held('iron_ingot'), 24)
})

test('a replacement pickaxe during Nether recovery checks all three home ovens after a death', async () => {
  const f = furnaceWorkServer()
  f.ctx.memory.stage = 'nether'
  f.ctx.memory.nether = { roundTrip: true }
  f.ctx.memory.recovery = { rearm: true, lootChecked: true, gather: { name: 'iron_pickaxe', count: 1 } }
  f.ctx.memory.lootRecovery = { dimension: 'nether', at: Date.now() }
  f.ctx.shared.expeditionStarterOnly = true
  f.ctx.minePorts = {}
  const life = { ...f.state.lifecycle, connectionId: f.state.connectionId }
  const raw = () => ({ ...f.state, lifecycle: undefined })
  // Live Runtime publishes the death counter on the host life port.
  Object.assign(f.ctx.runtime, { raw, mineState: raw, host: () => ({ getLife: () => life }) })
  const far = [...f.ovens.values()][2]
  far.slots[2] = f.rawItem('iron_ingot', 5)
  const supplies = require('../src/modes/dragon-supplies').createDragonSupplies(f.ctx)
  await supplies.acquire('iron_ingot', 3)
  assert.equal(f.held('iron_ingot'), 5)
  assert.equal(far.slots[2].count, 0)
  assert.equal(f.ctx.memory.lootRecovery.dimension, 'nether')
})

test('a Nether refit collects an earlier ingot batch from the other home oven before making a new ore order', async () => {
  const f = furnaceWorkServer()
  f.ctx.memory.stage = 'nether'
  f.ctx.memory.nether = { roundTrip: true }
  f.ctx.shared.expeditionStarterOnly = true
  f.ctx.minePorts = {}
  const left = [...f.ovens.values()][1]
  left.slots[2] = f.rawItem('iron_ingot', 5)
  const supplies = require('../src/modes/dragon-supplies').createDragonSupplies(f.ctx)
  const out = await supplies.acquire('iron_ingot', 2)
  assert.equal(f.held('iron_ingot'), 5, JSON.stringify({ out, opens: f.opens }))
  assert.equal(left.slots[2].count, 0)
  assert.deepEqual(f.requests.map(q => q.kind), ['take'])
  assert.deepEqual(f.acquired, [])
})

test('a restarted equipment visit reads the reserved ore after another piece used the carried ingots', async () => {
  const f = furnaceWorkServer({ raw_iron: 5, coal: 1, iron_ingot: 3 })
  const prepare = target => require('../src/modes/dragon-home-iron').prepareTripIron(f.ctx, target, { held: f.held, house: f.ctx.house, acquire: f.ctx.supplies.acquire })
  await prepare(19)
  assert.equal(f.held('raw_iron'), 0)
  delete f.ctx.memory.early.tripIron
  f.set('iron_ingot', 0)
  f.receiveInventory()
  f.cooked()
  const out = await prepare(11)
  assert.equal(f.held('iron_ingot'), 5, 'the five actual furnace slots become inventory only on collection')
  assert.equal(out.done, false)
  assert.equal(f.ctx.memory.early.tripIron, undefined)
  assert.deepEqual(f.acquired, [])
})

test('native furnace receipts distribute 24 inputs over three ovens and reentry never procures or inserts them twice', async () => {
  const f = furnaceWorkServer({ raw_iron: 24, coal: 3 })
  const prepared = await visit(f)
  assert.equal(prepared.checked, true)
  assert.equal(prepared.done, false)
  assert.equal(prepared.reserved, 24)
  assert.equal(prepared.missingInput, 0)
  assert.equal(prepared.inserted, 24)
  assert.equal(f.held('iron_ingot'), 0)
  assert.equal(f.furnace.snapshot().waitingOutput, false)
  assert.deepEqual([...f.ovens.values()].map(oven => oven.slots[0].count), [8, 8, 8])
  assert.deepEqual(f.requests.map(row => row.kind), ['input', 'fuel', 'input', 'fuel', 'input', 'fuel'])
  assert.equal(f.furnace.snapshot().window, null)
  f.advance(600000)
  const repeated = await visit(f)
  assert.equal(repeated.done, false, 'elapsed time does not finish a cook')
  assert.equal(repeated.missingInput, 0)
  assert.equal(f.requests.length, 6)
  assert.equal(furnaceWorkPending(f.ctx, 'minecraft:iron_ingot'), true)
  f.cooked()
  const collected = await visit(f)
  assert.equal(collected.done, true)
  assert.equal(collected.produced, 24)
  assert.equal(f.held('iron_ingot'), 24)
  assert.equal(furnaceWorkPending(f.ctx, 'minecraft:iron_ingot'), false)
  assert.equal(f.requests.filter(row => row.kind === 'take').length, 3)
  assert.equal(f.idleChecks(), f.requests.length, 'every native transfer passes through the actual Runtime idle gate')
})

test('production home iron prepare yields for a confirmed construction step, then collects before completing equipment', async () => {
  const f = furnaceWorkServer({ raw_iron: 24, coal: 3, cobblestone: 65 })
  const batch = f.ctx.memory.early.reserveIron = { target: 24 }
  const prepare = () => prepareHomeIron(f.ctx, batch, { held: f.held, house: f.ctx.house, acquire: f.ctx.supplies.acquire })
  const first = await prepare()
  assert.equal(first.done, false, first.reason)
  assert.equal(first.cooking, true, first.reason)
  assert.equal(f.requests.filter(row => row.kind === 'input').length, 3)
  assert.equal(batch.rawTarget, undefined)
  const state = progressOf(f.ctx), plan = model.plan(f.world.origin)
  state.origin = f.world.origin; state.adopted = true; state.operational = true; state.wasAway = false
  state.verificationScope = liveScope(f.ctx)
  state.verifiedPairs = plan.chestPairs.map(pair => ({ ...pair[0].position }))
  f.ctx.shared.waterguardAutoBuild = true
  const missing = plan.steps.find(step => step.component === 'shell.inner' && step.nativeItem === 'minecraft:cobblestone' && step.local.y === 1)
  for (const cell of missing.expectedCells) f.world.set(cell.position, received('air'))
  const built = []
  const work = await runWaterguard(f.ctx, { execute: async (ctx, step, hooks) => {
    assert.equal(await hooks.beforeAction({ action: 'place', stepId: step.id, position: step.position, item: step.nativeItem }), true)
    assert.equal(step.nativeItem, 'minecraft:cobblestone')
    for (const cell of step.expectedCells) f.world.set(cell.position, received(cell.nativeItem, model.propertiesFor(cell)))
    f.set('cobblestone', f.held('cobblestone') - 1)
    built.push(step.id)
    return { status: 'completed', serverConfirmed: true, stepId: step.id }
  } })
  assert.equal(work?.code, 'WATERGUARD_PROGRESS', work?.reason)
  assert.equal(built.length, 1)
  assert.equal(f.held('cobblestone'), 64, 'the mine reserve remains after nearby work')
  assert.equal(f.held('iron_ingot'), 0)
  assert.equal((await prepare()).done, false)
  assert.equal(batch.rawTarget, undefined, 'iron already in three ovens does not trigger another mining request')
  f.cooked()
  const last = await prepare()
  assert.equal(last.done, true, last.reason)
  assert.equal(f.held('iron_ingot'), 24)
  assert.equal(f.acquired.length, 0)
})

test('base material preparation shares native furnace reservations across reload and protects mining stock', async () => {
  const f = furnaceWorkServer({ cobblestone: 88, coal: 19 })
  const step = { kind: 'place', item: 'stone', nativeItem: 'minecraft:stone', origin: f.world.origin }
  const first = await ensureWaterguardMaterial(f.ctx, step, { amount: 24 })
  assert.equal(first.cooking, true, first.reason)
  assert.equal(first.ready, false)
  assert.equal(f.held('cobblestone'), 64)
  assert.equal(f.held('coal'), 16)
  assert.equal(f.requests.filter(row => row.kind === 'input').length, 3)
  // Restore just the durable checkpoint and replace action-local house ports.
  f.ctx.memory = structuredClone(f.saves.at(-1)); f.ctx.house = f.ports()
  const repeated = await ensureWaterguardMaterial(f.ctx, step, { amount: 24 })
  assert.equal(repeated.cooking, true)
  assert.equal(f.acquired.length, 0)
  assert.equal(f.requests.length, 6)
  f.cooked('stone')
  const done = await ensureWaterguardMaterial(f.ctx, step, { amount: 24 })
  assert.equal(done.ready, true, done.reason)
  assert.equal(f.held('stone'), 24)
  assert.equal(f.held('cobblestone'), 64)
})

test('the real builder starts a stone-button cook and places an already-carried torch in the same dispatch', async () => {
  const f = furnaceWorkServer({ cobblestone: 65, coal: 17, torch: 33 })
  const state = progressOf(f.ctx), plan = model.plan(f.world.origin)
  const floors = new Set(plan.floor.map(step => JSON.stringify(step.position)))
  for (let dx = -1; dx <= 18; dx++) for (let dz = -1; dz <= 17; dz++) {
    const at = { x: f.world.origin.x + dx, y: f.world.origin.y, z: f.world.origin.z + dz }
    if (!floors.has(JSON.stringify(at))) f.world.set(at, received('cobblestone'))
  }
  state.origin = f.world.origin; state.adopted = true; state.operational = true; state.wasAway = false
  state.verificationScope = liveScope(f.ctx); state.verifiedPairs = plan.chestPairs.map(pair => ({ ...pair[0].position }))
  f.ctx.shared.playerChestMemory = { seen: new Map(plan.chestPairs.map(pair => [[pair[0].position.x, pair[0].position.y, pair[0].position.z].join(','), Array.from({ length: 54 }, () => ({ count: 0 }))])) }
  f.ctx.shared.waterguardAutoBuild = true
  const button = plan.steps.find(step => step.nativeItem === 'minecraft:stone_button')
  const torch = plan.steps.find(step => step.component === 'lighting.interior')
  for (const step of [button, torch]) for (const cell of step.expectedCells) f.world.set(cell.position, received('air'))
  const placed = []
  const result = await runWaterguard(f.ctx, { execute: async (ctx, step, hooks) => {
    assert.equal(step.id, torch.id, 'the pending smelt must not consume the entire construction turn')
    assert.equal(await hooks.beforeAction({ action: 'place', stepId: step.id, position: step.position, item: step.nativeItem }), true)
    for (const cell of step.expectedCells) f.world.set(cell.position, received(cell.nativeItem, model.propertiesFor(cell)))
    f.set('torch', 32); placed.push(step.id)
    return { status: 'completed', serverConfirmed: true, stepId: step.id }
  } })
  assert.equal(result?.code, 'WATERGUARD_PROGRESS', result?.reason)
  assert.deepEqual(placed, [torch.id])
  assert.equal(f.held('cobblestone'), 64)
  assert.equal(f.held('coal'), 16)
  assert.equal(f.held('stone'), 0)
  assert.equal(furnaceWorkPending(f.ctx, 'minecraft:stone'), true)
  assert.equal(model.standing(button, f.world.getBlock), false)
  assert.equal(f.furnace.snapshot().window, null)
  assert.equal(f.acquired.length, 0)
})

test('unrecorded furnace inputs are inspected across all ovens before requesting any missing raw iron', async () => {
  const f = furnaceWorkServer({ coal: 3 })
  for (const oven of f.ovens.values()) { oven.slots[0] = f.rawItem('raw_iron', 8); oven.slots[1] = f.rawItem('coal', 1) }
  const out = await visit(f)
  assert.equal(out.checked, true)
  assert.equal(out.missingInput, 0)
  assert.equal(out.done, false)
  assert.equal(f.requests.length, 0)
  const unknown = furnaceWorkServer({ raw_iron: 24, coal: 3 })
  ;[...unknown.ovens.values()][1].known = false
  const unread = await visit(unknown)
  assert.equal(unread.checked, false)
  assert.equal(unread.missingInput, undefined)
  assert.equal(unknown.requests.length, 0)
})

test('input consumed before the output-slot packet arrives stays reserved until a fresh full furnace read', async () => {
  const f = furnaceWorkServer({ raw_iron: 24 })
  for (const oven of f.ovens.values()) oven.slots[1] = f.rawItem('coal', 1)
  let consumed = false
  f.beforeReceipt((entry, oven) => {
    if (entry.kind !== 'input' || consumed) return
    consumed = true
    oven.slots[0] = f.rawItem('raw_iron', entry.count - 1)
    oven.slots[2] = f.rawItem('iron_ingot', 1)
  })
  const prepared = await visit(f, { ...iron(24), requireWholeInput: true })
  assert.equal(prepared.checked, true, prepared.reason)
  assert.equal(prepared.inserted, 24)
  assert.equal(prepared.reserved, 24)
  assert.equal(prepared.missingInput, 0)
  assert.equal(prepared.done, false)
  assert.equal(f.held('iron_ingot'), 0)
  const fresh = await visit(f)
  assert.equal(fresh.produced, 1)
  assert.equal(fresh.reserved, 23)
  assert.equal(fresh.missingInput, 0)
  f.cooked()
  assert.equal((await visit(f)).done, true)
  assert.equal(f.held('iron_ingot'), 24)
})

test('a cancelled confirmed input is recovered on a new life without crediting or duplicating output', async () => {
  const f = furnaceWorkServer({ raw_iron: 24, coal: 3 })
  f.afterReceipt(entry => { if (entry.kind === 'input') f.cancel(true) })
  const interrupted = await visit(f)
  assert.equal(interrupted.done, false)
  assert.equal(f.requests.length, 1)
  assert.equal(f.held('iron_ingot'), 0)
  f.cancel(false); f.afterReceipt(null); f.state.lifecycle.deathId++
  f.ctx.memory = structuredClone(f.saves.at(-1)); f.ctx.house = f.ports()
  const resumed = await visit(f)
  assert.equal(resumed.checked, true, resumed.reason)
  assert.equal(resumed.reserved, 24)
  assert.equal(resumed.done, false)
  assert.equal(f.requests.filter(row => row.kind === 'input').reduce((n, row) => n + row.count, 0), 24)
  assert.deepEqual([...f.ovens.values()].map(oven => oven.slots[0].count), [8, 8, 8])
})

test('an ambiguous transfer is not resent across death on the same connection, and a new connection revalidates it', async () => {
  const f = furnaceWorkServer({ raw_iron: 8, coal: 1 })
  f.reply(false)
  const out = await visit(f, iron(8))
  assert.equal(out.checked, false)
  assert.equal(f.requests.length, 1)
  assert.ok(f.ctx.memory.early.furnaceWork.ovens[0].intent)
  f.receiveInventory(); f.reply(true)
  const repeated = await visit(f, iron(8))
  assert.equal(repeated.checked, false)
  assert.equal(f.requests.length, 1, 'same-session empty slots do not prove an old queued transfer was rejected')
  f.state.lifecycle.deathId++
  assert.equal((await visit(f, iron(8))).checked, false, 'death alone does not retire a queued request on the same transport')
  assert.equal(f.requests.length, 1)
  f.state.connectionId = 'connection-2'
  const resumed = await visit(f, iron(8))
  assert.equal(resumed.checked, true)
  assert.equal(resumed.reserved, 8)
  assert.equal(f.held('iron_ingot'), 0)
})

test('three cold occupied ovens recover one real input stack to bootstrap charcoal, then resume all iron work', async () => {
  const f = furnaceWorkServer({ oak_log: 3, oak_planks: 2 })
  for (const oven of f.ovens.values()) oven.slots[0] = f.rawItem('raw_iron', 8)
  const batch = f.ctx.memory.early.reserveIron = { target: 24 }
  const prepare = () => prepareHomeIron(f.ctx, batch, { held: f.held, house: f.ctx.house, acquire: f.ctx.supplies.acquire })
  const fuel = await prepare()
  assert.equal(fuel.done, false)
  assert.equal(fuel.cooking, true, fuel.reason)
  assert.equal(fuel.result?.retry?.kind, 'time')
  assert.equal(fuel.result?.retry?.ms, 3000)
  assert.equal(f.requests.filter(row => row.kind === 'take_input').length, 1)
  assert.equal(f.held('raw_iron'), 8, 'recovered ore is credited by its native transfer into the bag')
  assert.equal(f.held('iron_ingot'), 0)
  assert.equal(f.acquired.length, 0)
  f.cooked('charcoal')
  const working = await prepare()
  assert.equal(working.done, false)
  assert.equal(f.held('raw_iron'), 0)
  assert.deepEqual([...f.ovens.values()].map(oven => oven.slots[0].count), [8, 8, 8])
  f.cooked()
  assert.equal((await prepare()).done, true)
  assert.equal(f.held('iron_ingot'), 24)
  assert.equal(f.acquired.length, 0)
})

test('switching from cold stone batches to equipment recovers actual inputs and uses all three ovens for iron', async () => {
  const f = furnaceWorkServer({ raw_iron: 24, coal: 3 })
  for (const oven of f.ovens.values()) oven.slots[0] = f.rawItem('cobblestone', 8)
  const batch = { target: 24 }
  const out = await prepareHomeIron(f.ctx, batch, { held: f.held, house: f.ctx.house, acquire: f.ctx.supplies.acquire })
  assert.equal(out.cooking, true, out.reason)
  assert.equal(out.result?.retry?.ms, 3000)
  assert.equal(f.requests.filter(row => row.kind === 'take_input').length, 3)
  assert.equal(f.held('cobblestone'), 24)
  assert.equal(f.held('raw_iron'), 0)
  assert.equal(batch.rawTarget, undefined)
  assert.equal(f.acquired.length, 0)
  const unknown = furnaceWorkServer({ raw_iron: 24, coal: 3 })
  for (const oven of unknown.ovens.values()) { oven.slots[0] = unknown.rawItem('cobblestone', 8); oven.burning = null }
  await visit(unknown)
  assert.equal(unknown.requests.length, 0, 'unreceived burn state never certifies a cold foreign input')
})

test('an unrelated bag increase cannot settle an ambiguous take while the same output remains in the oven', async () => {
  const f = furnaceWorkServer(), oven = [...f.ovens.values()][0]
  oven.slots[2] = f.rawItem('iron_ingot', 8)
  f.reply(false)
  assert.equal((await visit(f, iron(8))).checked, false)
  assert.equal(f.requests.length, 1)
  f.set('iron_ingot', 8); f.receiveInventory(); f.reply(true)
  assert.equal((await visit(f, iron(8))).checked, false)
  assert.equal(f.requests.length, 1, 'the old output quantity must decrease too')
})

test('take reconciliation preserves input plus output mass while cooking continues between receipts', async () => {
  const f = furnaceWorkServer(), oven = [...f.ovens.values()][0]
  oven.slots[0] = f.rawItem('raw_iron', 8); oven.slots[1] = f.rawItem('coal', 1); oven.slots[2] = f.rawItem('iron_ingot', 8)
  f.reply(false)
  assert.equal((await visit(f, iron(16))).checked, false)
  f.set('iron_ingot', 8); oven.slots[0] = f.rawItem('raw_iron', 4); oven.slots[2] = f.rawItem('iron_ingot', 4)
  f.receiveInventory(); f.reply(true)
  const out = await visit(f, iron(16))
  assert.equal(out.checked, true, out.reason)
  assert.equal(out.done, false)
  assert.equal(out.reserved, 4)
  assert.equal(out.missingInput, 0)
  assert.equal(f.held('iron_ingot'), 12)
  assert.deepEqual(f.requests.map(row => [row.kind, row.count]), [['take', 8], ['take', 4]])
})

test('actual Runtime idle ownership blocks every furnace mutation before sending', async () => {
  const f = furnaceWorkServer({ raw_iron: 24, coal: 3 })
  f.block(true)
  assert.equal((await visit(f)).checked, false)
  assert.equal(f.requests.length, 0)
  assert.equal(f.idleChecks(), 1)
  f.block(false)
  assert.equal((await visit(f)).inserted, 24)
  assert.equal(f.requests.length, 6)
})

test('unknown inventory, mismatched open coordinates and failed checkpoint all prevent native mutations', async () => {
  for (const setup of [f => f.known(false), f => f.wrongWindow(true), f => f.saveOk(false)]) {
    const f = furnaceWorkServer({ raw_iron: 24, coal: 3 }); setup(f)
    assert.equal((await visit(f)).checked, false)
    assert.equal(f.requests.length, 0)
  }
  const f = furnaceWorkServer({ raw_iron: 24, coal: 3 })
  await visit(f)
  f.state.realm.id = 'different-realm'
  const before = f.requests.length
  assert.equal((await visit(f)).checked, false)
  assert.equal(f.requests.length, before)
})

test('closing a cancelled visit never closes a newly opened window even if its id is reused', async () => {
  const f = furnaceWorkServer({ raw_iron: 8, coal: 1 })
  f.afterReceipt(entry => {
    if (entry.kind !== 'input') return
    const opened = f.furnace.snapshot().window
    f.cancel(true)
    f.furnace.applyPacket('container_open', { window_id: opened.id, window_type: 'furnace', coordinates: homeFurnaces(f.ctx)[1] })
  })
  await visit(f, iron(8))
  assert.notEqual(f.furnace.snapshot().window, null)
  assert.deepEqual(f.furnace.snapshot().window.coordinates, homeFurnaces(f.ctx)[1])
  assert.equal(f.requests.length, 1)
})
