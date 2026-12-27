'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { insideMine } = require('../src/modes/mining/mine-location')
const { classifyMineCell } = require('../src/modes/mining/mine-geometry')
const { createMineTable } = require('../src/modes/mining/mine-table')
const { inMain, REQUEST, NIGHT } = require('./helpers/branch-mine-table')

test('fuel for a home reserve furnace can be crafted from carried logs despite a suspended night section', async t => {
  const { w, set, count } = await inMain(t)
  const { mineSteps } = require('../src/modes/mining/mine-geometry')
  const cursor = w.branch.progress.upper.cursor
  const step = mineSteps(w.plan, { layer: 'upper' })[cursor]
  w.branch.request = { requester: 'early', layer: 'lower', resource: 'diamond', targetHeld: 4 }
  const task = { layer: 'upper', stepId: step.id, cursor, startedAt: Date.now() }
  w.branch.segmentTask = { ...task }
  w.ctx.memory.stage = 'early'
  w.ctx.memory.goal = { key: 'early.home_reserve' }
  w.ctx.memory.early.reserveIron = { target: 7 }
  w.ctx.shared.expeditionStarterOnly = true
  w.ctx.shared.worldClocks = { overworld: { ...NIGHT.overworld, time: 5000 } }
  w.setFeet(w.plan.shaft.approach)
  assert.equal(insideMine(w.ctx, w.branch), false)
  set('oak_log', 6)
  set('oak_planks', 0)
  set('stone_sword', 1)
  const climbs = w.climbs.length
  const out = await w.ctx.supplies.acquire('planks', 1)
  assert.equal(count('oak_planks'), 4, JSON.stringify(out))
  delete w.ctx.memory.early.reserveIron
  w.ctx.memory.early.gather = { name: 'shield', count: 1, homeEquipment: true }
  // The shield asks for its ingredients in a nested acquire without an
  // atHome flag. The same reserve goal still owns those crafts.
  set('oak_planks', 0)
  const parts = await w.ctx.supplies.acquire('planks', 6)
  assert.ok(count('oak_planks') > 0, JSON.stringify(parts))
  assert.equal(w.climbs.length, climbs)
  assert.deepEqual(w.branch.segmentTask, task)
  assert.equal(w.branch.progress.upper.cursor, cursor)
})

test('a lava search beside the planned mine can use the carried table without a climb to storage', async t => {
  const { w, set, count } = await inMain(t)
  const at = { x: 6.5, y: 53, z: 2.5 }
  for (const y of [53, 54]) w.put({ x: 6, y, z: 2 }, 'air')
  w.setFeet(at)
  assert.equal(insideMine(w.ctx, w.branch), false)
  set('crafting_table', 1)
  set('stone_pickaxe', 0)
  set('cobblestone', 12)
  set('stick', 6)
  const table = createMineTable(w.ctx, w.ctx.minePorts, { localOnly: true })
  assert.equal(table.ready(w.branch), true)
  const work = await table.set(w.branch)
  assert.ok(work?.cell)
  assert.equal(count('crafting_table'), 0)
  assert.ok(insideMine(w.ctx, w.branch) === false)
})

test('a finished diamond order can use spare wood at night after its carried workbench was lost', async t => {
  const { w, count, set, placed } = await inMain(t)
  const night = require('../src/modes/mining/mine-night')
  w.ctx.shared.expeditionStarterOnly = true
  w.ctx.memory.goal = { key: 'early.diamond' }
  w.branch.request = { layer: 'upper', requester: 'early', resource: 'diamond', targetHeld: 2 }
  set('crafting_table', 0); set('oak_log', 5); set('diamond_pickaxe', 1); set('stick', 1); set('diamond', 1)
  const climbs = w.climbs.length
  night.hold(w.ctx)
  assert.equal(night.held(w.ctx).wait.code, 'DAWN', 'an incomplete recipe cannot consume the spare log')
  set('diamond', 3)
  assert.equal(night.held(w.ctx), null)
  for (let n = 0; n < 4 && !count('diamond_sword'); n++) await w.ctx.supplies.acquire('diamond_sword', 1)
  assert.equal(count('diamond_sword'), 1, JSON.stringify(w.lines.slice(-4)))
  assert.equal(count('diamond'), 1)
  assert.equal(placed.length, 1)
  assert.equal(w.climbs.length, climbs)
  assert.equal(w.ctx.shared.mineNightHold, undefined)
})

test('a pick made at night keeps the ore trip working while the table pickup is still in flight', async t => {
  const { w, count, set, crafted } = await inMain(t)
  set('stone_pickaxe', 0)
  set('crafting_table', 1)
  const climbs = w.climbs.length
  const recover = async p => {
    w.put(p, 'air')
    return { phase: 'deferred', code: 'STATION_PICKUP_UNREACHABLE' }
  }
  w.ctx.operations.playerWorkstations.recoverAt = recover
  w.ctx.operations.playerWorkstations.recoverNearby = async () => []
  await w.ctx.supplies.acquire('raw_iron', 8)
  assert.equal(count('stone_pickaxe'), 1, JSON.stringify(crafted))
  assert.equal(count('crafting_table'), 0)
  assert.equal(w.ctx.shared.mineNightHold, undefined, 'no exit for an optional second pick')
  assert.equal(w.climbs.length, climbs)
})

test('a low torch supply during the iron refit takes the coal from the same landing before burning the last log', async t => {
  const { w, count, set } = await inMain(t)
  w.ctx.shared.worldClocks = { overworld: { ...NIGHT.overworld, time: 3 * 24000 + 7400 } }
  w.ctx.shared.expeditionStarterOnly = true
  w.ctx.memory.stage = 'nether'
  set('torch', 3)
  set('coal', 0)
  set('charcoal', 0)
  set('stick', 9)
  set('oak_log', 1)
  const pair = w.plan.storage.find(r => r.layer === 'upper').pairs.find(p => p.id === 'upper:cargo-0')
  const room = w.boxes.get(pair.id)
  room[0] = { slot: 0, name: 'minecraft:coal', count: 1, known: true }
  const p = pair.positions[0]
  w.ctx.shared.playerChestMemory.seen.set([p.x, p.y, p.z].join(), structuredClone(room))
  const request = { resource: 'raw_iron', targetHeld: 20, requester: 'nether', layer: 'upper' }
  w.branch.request = request
  const climbs = w.climbs.length
  const ensure = () => w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request })
  for (let i = 0; i < 3 && !count('coal'); i++) await ensure()
  assert.equal(count('coal'), 1)
  assert.equal(count('torch'), 3)
  assert.equal(count('oak_log'), 1)
  assert.equal(w.climbs.length, climbs)
  assert.equal(w.branch.request, request)
})

test('a daytime iron refit keeps seven lights and its workshop wood underground until a refill is needed', async t => {
  const { w, count, set } = await inMain(t)
  w.ctx.shared.worldClocks = { overworld: { ...NIGHT.overworld, time: 3 * 24000 + 9200 } }
  w.ctx.shared.expeditionStarterOnly = true
  w.ctx.memory.stage = 'nether'
  set('torch', 7)
  set('oak_log', 2)
  set('oak_planks', 2)
  set('stick', 6)
  set('coal', 0)
  set('charcoal', 0)
  const request = { resource: 'raw_iron', targetHeld: 22, requester: 'nether', layer: 'upper' }
  w.branch.request = request
  w.branch.refillTorches = true
  const climbs = w.climbs.length, opened = w.opened.length
  const ensure = () => w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request })
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  assert.equal(count('torch'), 7)
  assert.equal(count('oak_log'), 2)
  assert.equal(w.opened.length, opened)
  assert.equal(w.climbs.length, climbs)
  assert.equal(w.branch.refillTorches, undefined)
  set('torch', 1)
  assert.notEqual((await ensure()).code, 'MINE_SUPPLIES_READY')
})

test('at night seven carried torches keep the corridor working even with logs that would need the surface furnace', async t => {
  const { w, count, set } = await inMain(t)
  set('torch', 7)
  set('oak_log', 18)
  set('oak_planks', 2)
  w.branch.storage.pairs = {}
  const out = await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  assert.equal(out.code, 'MINE_SUPPLIES_READY')
  assert.equal(count('torch'), 7)
  assert.equal(w.ctx.shared.mineNightHold, undefined)
  assert.equal(w.branch.refillTorches, undefined)
})

test('the two-torch margin with sticks also applies when wood cannot be smelted overnight', async t => {
  const { w, count, set } = await inMain(t)
  set('oak_log', 4)
  set('oak_planks', 2)
  set('stick', 11)
  w.branch.storage.pairs = {}
  const ensure = () => w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  for (const lights of [3, 2]) {
    set('torch', lights)
    w.branch.refillTorches = true
    assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
    assert.equal(count('torch'), lights)
    assert.equal(w.ctx.shared.mineNightHold, undefined)
    assert.equal(w.branch.refillTorches, undefined)
  }
  set('torch', 1)
  assert.equal((await ensure()).code, 'MINE_NIGHT_HOLD')
  assert.equal(count('torch'), 1)
})

test('daylight does not force a furnace trip when the known diamond approach and two spare lights fit', async t => {
  const { w, set } = await inMain(t)
  const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
  w.ctx.shared.worldClocks = { overworld: { ...NIGHT.overworld, time: 3 * 24000 + 1600 } }
  w.ctx.shared.expeditionStarterOnly = true
  w.ctx.memory.stage = 'early'
  w.branch.request = { requester: 'early', resource: 'diamond', layer: 'upper', targetHeld: 4 }
  const level = w.plan.layers.find(l => l.id === 'upper')
  const work = mineSteps(w.plan, { layer: 'upper' }).slice(w.branch.progress.upper.cursor)
  let lights = 0
  const target = work.find(s => (lights += stepCells(w.plan, s).torch.length) >= 3)
  level.lastDiamondStep = target.id
  set('torch', lights + 2)
  set('oak_log', 7)
  set('oak_planks', 4)
  assert.ok(w.branch.storage.pairs['upper:supply'])
  const opened = w.opened.length, walked = w.walks.length
  const ensure = () => w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: w.branch.request })
  const climbs = w.climbs.length
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  assert.equal(w.climbs.length, climbs)
  assert.equal(w.opened.length, opened, 'no trip to the supply chest for a surplus')
  assert.equal(w.walks.length, walked)
  set('torch', lights + 1)
  assert.notEqual((await ensure()).code, 'MINE_SUPPLIES_READY')
  assert.ok(w.opened.length > opened, 'one torch short does check the supply room')
})

test('a short diamond approach budgets its floor before leaving the face for a slab refill', async t => {
  const { w, set } = await inMain(t)
  const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
  w.ctx.shared.expeditionStarterOnly = true
  w.ctx.memory.stage = 'early'
  w.branch.request = { requester: 'early', resource: 'diamond', layer: 'upper', targetHeld: 4 }
  const next = mineSteps(w.plan, { layer: 'upper' })[w.branch.progress.upper.cursor]
  const count = stepCells(w.plan, next).floor.length
  assert.ok(count > 0 && count + 2 < 12)
  w.plan.layers.find(l => l.id === 'upper').lastDiamondStep = next.id
  set('cobblestone_slab', 0)
  set('cobbled_deepslate_slab', count + 2)
  set('torch', 4)
  const opened = w.opened.length, walked = w.walks.length
  const ensure = () => w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: w.branch.request })
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
  assert.equal(w.opened.length, opened)
  assert.equal(w.walks.length, walked)
  set('cobbled_deepslate_slab', count - 1)
  await ensure()
  assert.ok(w.opened.length > opened)
})

test('two nearly broken picks together are not enough to open the next section and a wall for a new one', async t => {
  const { w, count, set, placed } = await inMain(t)
  set('crafting_table', 1)
  const stone = w.items.find(i => i.name === 'minecraft:stone_pickaxe')
  const iron = w.items.find(i => i.name === 'minecraft:iron_pickaxe')
  const wear = (tool, left, max) => Object.assign(tool, { maxDurability: max, durabilityRemaining: left, durabilityUsed: max - left })
  wear(stone, 14, 131)
  wear(iron, 64, 250)
  const climbs = w.climbs.length
  const run = () => w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  await run()
  assert.equal(placed.length, 0)
  wear(iron, 2, 250)
  await run()
  assert.equal(count('stone_pickaxe'), 2)
  assert.equal(iron.count, 1)
  assert.equal(stone.count, 1)
  assert.equal(w.climbs.length, climbs)
  assert.equal(count('crafting_table'), 1)
  await run()
  assert.equal(count('stone_pickaxe'), 2)
})

test('the last worn stone pick opens the wall for its own spare before it breaks, without a climb', async t => {
  const { w, count, set, placed, recovered } = await inMain(t)
  set('iron_pickaxe', 0)
  set('crafting_table', 1)
  const old = w.items.find(i => i.name === 'minecraft:stone_pickaxe')
  old.durabilityRemaining = 11
  old.durabilityUsed = old.maxDurability - 11
  const climbs = w.climbs.length
  await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  assert.equal(count('stone_pickaxe'), 2)
  assert.equal(old.count, 1, 'the worn pick is kept')
  assert.ok(placed.length > 0)
  assert.equal(recovered.length, placed.length)
  assert.equal(w.climbs.length, climbs)
  await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  assert.equal(count('stone_pickaxe'), 2)
})

test('a received deepslate pick recipe keeps the stone tool supply underground without counting mixed or unreceived ingredients', async t => {
  const { w, count, set, crafted } = await inMain(t)
  set('stone_pickaxe', 0); set('crafting_table', 1); set('cobblestone', 1); set('cobbled_deepslate', 2)
  let available = true
  w.ctx.runtime.deepPickRecipe = () => available
  const climbs = w.climbs.length
  const ensure = () => w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  assert.notEqual((await ensure()).code, 'MINE_TOOL_SUPPLY')
  set('cobbled_deepslate', 64)
  available = false
  assert.notEqual((await ensure()).code, 'MINE_TOOL_SUPPLY')
  assert.equal(count('stone_pickaxe'), 0)
  available = true
  const result = await ensure()
  assert.equal(result.code, 'MINE_TOOL_SUPPLY', JSON.stringify({ result, crafted, lines: w.lines.slice(-4) }))
  assert.equal(count('stone_pickaxe'), 4)
  assert.equal(count('cobbled_deepslate'), 52)
  assert.equal(w.climbs.length, climbs)
})

test('at night in the main, the stone pickaxes for the rock are made at the table set into the wall, and the table comes back', async t => {
  const { w, count, set, placed, crafted, recovered } = await inMain(t)
  set('stone_pickaxe', 0); set('crafting_table', 1)
  const feet = w.feet(), climbs = w.climbs.length
  const out = await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  assert.equal(out.code, 'MINE_TOOL_SUPPLY', JSON.stringify(out))
  // Four: the one asked for and three spares of the parts carried (mine-tools.js), each at the wall's table.
  assert.equal(count('stone_pickaxe'), 4, JSON.stringify({ out, crafted }))
  assert.ok(crafted.filter(c => c.output === 'minecraft:stone_pickaxe').every(c => c.at?.x === 11 && c.at.y === 66 && c.at.z === 4), JSON.stringify(crafted))
  // Rock beside the main, no part of the plan: dug once, the table put down there for each craft and taken back.
  assert.equal(classifyMineCell(w.plan, { x: 11, y: 66, z: 4 }).role, 'vein_candidate')
  assert.ok(placed.length >= 1 && placed.every(p => p.x === 11 && p.y === 66 && p.z === 4 && p.name === 'minecraft:crafting_table'), JSON.stringify(placed))
  assert.equal(recovered.length, placed.length)
  assert.equal(count('crafting_table'), 1)
  assert.equal(w.getBlock(11, 66, 4).name, 'minecraft:air')
  // No climb, no hold for the morning: the Bot stays where it was in its mine.
  assert.equal(w.climbs.length, climbs)
  assert.equal(w.ctx.shared.mineNightHold, undefined)
  assert.ok(Math.hypot(w.feet().x - feet.x, w.feet().z - feet.z) < 1, JSON.stringify(w.feet()))
  assert.ok(w.lines.some(line => /作業台を坑道の横 \(11, 66, 4\) に置き、地上へ上がらずにここで作ります/.test(line)), w.lines.join('\n'))
  // The next look finds the stone pickaxe for the rock.
  assert.equal((await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })).code !== 'MINE_TOOL_SUPPLY', true)
})
