'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { insideMine } = require('../src/modes/mining/mine-location')
const { classifyMineCell } = require('../src/modes/mining/mine-geometry')
const { createMineTable, REST_MS } = require('../src/modes/mining/mine-table')
const { inMain, REQUEST } = require('./helpers/branch-mine-table')

test('with no table carried, one is made of the wood beyond the sticks; with too little wood the old way to the surface is kept', async t => {
  {
    const { w, count, set, placed } = await inMain(t)
    set('stone_pickaxe', 0); set('stick', 0); set('oak_log', 2); set('crafting_table', 0)
    const climbs = w.climbs.length
    await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
    assert.ok(w.lines.some(line => /坑道の中で使う作業台を、持っている木で作りました/.test(line)), w.lines.join('\n'))
    assert.ok(count('stone_pickaxe') >= 2, `stone pickaxes ${count('stone_pickaxe')}`)
    assert.equal(count('crafting_table'), 1)
    assert.ok(placed.length >= 1)
    assert.equal(w.climbs.length, climbs)
    assert.equal(w.ctx.shared.mineNightHold, undefined)
  }
  {
    // One log: four planks, the table's, and none left for the sticks. No table is made; the night holds the climb.
    const { w, count, set, placed } = await inMain(t)
    set('stone_pickaxe', 0); set('stick', 0); set('oak_log', 1); set('crafting_table', 0)
    const climbs = w.climbs.length
    await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
    assert.equal(count('crafting_table'), 0)
    assert.equal(placed.length, 0)
    assert.equal(w.climbs.length, climbs)
    assert.deepEqual(w.ctx.shared.mineNightHold, { round: 3, dayTime: 15500 })
  }
})

test('the unfinished room can reach a wall from its middle over received slabs for a night refill', async t => {
  const { w, count, set, crafted, placed, recovered } = await inMain(t)
  const middle = { x: 4.5, y: 65.5, z: 5.5 }
  w.setFeet(middle)
  assert.equal(createMineTable(w.ctx).spots(w.plan).length, 0)
  set('cobblestone_slab', 0)
  set('crafting_table', 1)
  w.give('cobblestone', 64)
  // No commissioned supply pair yet.
  w.branch.storage.pairs = {}
  w.branch.segmentTask = { layer: 'upper', stepId: 'upper:lobby:3' }
  const interactions = w.ctx.operations.interactions, place = interactions.placeBlock
  let preflight = 0
  interactions.placeBlock = options => {
    if (!preflight++) throw new Error('採掘を停止してから操作してください。')
    return place(options)
  }
  const night = require('../src/modes/mining/mine-night')
  w.ctx.shared.mineTableRest = { until: Date.now() + 600000, why: 'MINE_TOOL_SUPPLY' }
  assert.equal(night.hold(w.ctx).code, 'MINE_NIGHT_HOLD')
  assert.equal(night.held(w.ctx), null, 'after getting picks, a local slab refill can proceed')
  const table = createMineTable(w.ctx, w.ctx.minePorts)
  w.ctx.shared.mineTableRest = { until: Date.now() + 600000, why: '採掘を停止してから操作してください。' }
  w.ctx.operations.mining.snapshot = () => ({ phase: 'mining', activeTarget: {} })
  assert.equal(table.resting(), true)
  w.ctx.operations.mining.snapshot = () => ({ phase: 'idle', activeTarget: null })
  assert.equal(table.resting(), false)
  assert.equal(night.hold(w.ctx).code, 'MINE_NIGHT_HOLD', 'an outdoor trip stays forbidden')
  assert.equal(night.held(w.ctx).wait.code, 'DAWN', 'no loop if the same local try fails')
  delete w.ctx.shared.mineNightHold
  const climbs = w.climbs.length
  await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  assert.ok(count('cobblestone_slab') > 0, JSON.stringify({ crafted, placed, lines: w.lines.slice(-3) }))
  assert.equal(classifyMineCell(w.plan, placed[0]).role, 'vein_candidate')
  assert.equal(recovered.length, placed.length)
  assert.equal(w.climbs.length, climbs)
  assert.equal(w.ctx.shared.mineNightHold, undefined)
  assert.equal(count('crafting_table'), 1)
  assert.equal(preflight, 2)
  assert.equal(placed.length, 1)
})

test('with only cargo installed, slab supplies stay at the working face when the stone and table are carried', async t => {
  const { w, count, set, crafted } = await inMain(t)
  set('cobblestone_slab', 0); set('crafting_table', 1); w.give('cobblestone', 64)
  const room = w.plan.storage.find(r => r.layer === 'upper')
  for (const pair of room.pairs) if (pair.purpose === 'supply') delete w.branch.storage.pairs[pair.id]
  assert.ok(room.pairs.some(pair => pair.purpose === 'cargo' && w.branch.storage.pairs[pair.id]))
  const started = w.feet(), opened = w.opened.length
  const result = await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  assert.ok(count('cobblestone_slab') > 0, JSON.stringify({ result, crafted }))
  assert.equal(w.opened.length, opened)
  assert.ok(Math.hypot(started.x - w.feet().x, started.z - w.feet().z) < 1)
})

test('the corridor slabs are made at the wall table at night instead of waiting for the morning', async t => {
  const { w, count, set, crafted, placed, recovered } = await inMain(t)
  set('cobblestone_slab', 0); set('crafting_table', 1); w.give('cobblestone', 64)
  const climbs = w.climbs.length, end = w.feet()
  // The supply pair is read first (its room is by the shaft, where no wall cell is free of the shaft's); then back at
  // the main's end, the slabs are made there.
  await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  delete w.ctx.shared.mineNightHold
  w.setFeet(end)
  let out
  for (let i = 0; i < 4 && !(count('cobblestone_slab') > 0); i++) out = await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  assert.ok(count('cobblestone_slab') > 0, JSON.stringify({ out, crafted }))
  // Made at the table the mine put into the wall where the Bot stood, and taken back.
  const at = crafted.find(c => c.output === 'minecraft:cobblestone_slab')?.at
  assert.ok(at && placed.some(p => p.x === at.x && p.y === at.y && p.z === at.z), JSON.stringify({ crafted, placed }))
  assert.equal(classifyMineCell(w.plan, at).role, 'vein_candidate')
  assert.ok(insideMine(w.ctx, w.branch))
  assert.equal(recovered.length, placed.length)
  assert.equal(count('crafting_table'), 1)
  assert.equal(w.climbs.length, climbs)
  assert.equal(w.ctx.shared.mineNightHold, undefined)
})

test('the ladders and chests of the level below are made of the logs carried at the wall table, until the wood runs out', async t => {
  const { w, count, set, crafted } = await inMain(t)
  set('ladder', 0); set('chest', 0); set('stick', 0); set('oak_log', 8); set('crafting_table', 0)
  const climbs = w.climbs.length, results = []
  for (let i = 0; i < 40; i++) {
    const out = await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'lower', request: REQUEST })
    results.push(out.code)
    if (out.code === 'MINE_NIGHT_HOLD' || out.status === 'completed') break
  }
  assert.ok(w.lines.some(line => /坑道の中で使う作業台を、持っている木で作りました/.test(line)), w.lines.join('\n'))
  // Eight logs: the table (one log), three batches of ladders (seven asked) and two chests (four asked).
  assert.ok(count('ladder') >= 7, JSON.stringify({ results, crafted }))
  assert.equal(count('chest'), 2, JSON.stringify({ results, crafted }))
  assert.ok(crafted.filter(c => /ladder|chest$/.test(c.output)).every(c => c.at && classifyMineCell(w.plan, c.at).role === 'vein_candidate'), JSON.stringify(crafted))
  assert.equal(count('crafting_table'), 1)
  // The other two chests wait for the morning's climb: no tree is looked for from the mine.
  assert.equal(results.at(-1), 'MINE_NIGHT_HOLD', JSON.stringify(results))
  assert.equal(count('oak_log'), 0)
  assert.equal(w.climbs.length, climbs)
})

test('the table goes only into a dry, unlit wall cell of no part of the plan, a pocket first; a refused one rests the way', async t => {
  const { w, set } = await inMain(t)
  set('crafting_table', 1)
  const table = createMineTable(w.ctx, { inventory: () => w.inv, block: p => w.getBlock(p.x, p.y, p.z), mine: () => null })
  // Beside the far end of the main: the main behind and before the Bot, the site's edge east, rock to the north.
  assert.deepEqual(table.spots(w.plan), [{ x: 11, y: 66, z: 4, dig: true }])
  w.put({ x: 11, y: 66, z: 4 }, 'air')
  assert.deepEqual(table.spots(w.plan), [{ x: 11, y: 66, z: 4, dig: false }])
  // Water behind the wall would open into the corridor; a torch hung on it would fall.
  w.put({ x: 11, y: 66, z: 4 }, 'stone'); w.put({ x: 11, y: 66, z: 3 }, 'water')
  assert.deepEqual(table.spots(w.plan), [])
  w.put({ x: 11, y: 66, z: 3 }, 'stone'); w.put({ x: 11, y: 67, z: 4 }, 'torch')
  assert.deepEqual(table.spots(w.plan), [])
  // Not from a rung: with a ladder where the floor would be, nothing beside the Bot is offered.
  w.put({ x: 11, y: 66, z: 3 }, 'stone'); w.put({ x: 11, y: 67, z: 4 }, 'stone')
  assert.equal(table.spots(w.plan).length, 1)
  const floor = { x: 11, y: 65, z: 5 }, slab = w.getBlock(floor.x, floor.y, floor.z)
  w.put(floor, 'ladder')
  assert.deepEqual(table.spots(w.plan), [])
  w.put(floor, slab.name.replace('minecraft:', ''), slab.properties)
  w.put({ x: 11, y: 67, z: 4 }, 'torch')
  // No cell here: the old way, and the next place is looked at again (no rest).
  assert.equal(await table.set(), null)
  assert.equal(table.ready(), true)
  assert.ok(w.lines.some(line => /ここでは坑道の横に作業台を置けるマスがないため、地上の作業台を使います/.test(line)), w.lines.join('\n'))
  // A placement the server refuses rests the wall table for REST_MS.
  w.put({ x: 11, y: 67, z: 4 }, 'stone'); w.put({ x: 11, y: 66, z: 4 }, 'air')
  w.ctx.operations.interactions.placeBlock = async () => { throw new Error('置けません') }
  assert.equal(await table.set(), null)
  assert.equal(table.ready(), false)
  assert.ok(w.lines.some(line => /坑道の中で作業台を使えなかったため（置けません）、10 分は地上の作業台を使います/.test(line)), w.lines.join('\n'))
  await w.ctx.sleep(REST_MS)
  assert.equal(table.ready(), true)
})

test('a table the workstation record does not take back is dug out of the wall and comes back to the bag', async t => {
  const { w, count, set } = await inMain(t)
  set('crafting_table', 1)
  delete w.ctx.operations.playerWorkstations
  const table = createMineTable(w.ctx, w.ctx.minePorts)
  const here = await table.set()
  assert.deepEqual(here, { cell: { x: 11, y: 66, z: 4 }, placed: true })
  assert.equal(w.getBlock(11, 66, 4).name, 'minecraft:crafting_table')
  assert.equal(count('crafting_table'), 0)
  assert.equal(await table.back(), true)
  assert.equal(w.getBlock(11, 66, 4).name, 'minecraft:air')
  assert.equal(count('crafting_table'), 1)
  assert.equal(w.ctx.shared.mineTablePlaced, undefined)
  // A craft cut off after the table went into the wall: the next step's look for its tools takes it back first.
  await table.set()
  assert.equal(w.getBlock(11, 66, 4).name, 'minecraft:crafting_table')
  await w.ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: REQUEST })
  assert.equal(w.getBlock(11, 66, 4).name, 'minecraft:air')
  assert.equal(count('crafting_table'), 1)
  assert.equal(w.ctx.shared.mineTablePlaced, undefined)
})

// Any other craft at a table in the mine (dragon-supplies.js `station`): a table carried into the mine goes into the wall
// too, so that a sword lost in the mine at night is not made only in the morning on the surface.
test('a sword made in the mine at night is made at the carried table set into the wall, with no climb', async t => {
  const { w, count, set, crafted, placed, recovered } = await inMain(t)
  set('crafting_table', 1)
  const climbs = w.climbs.length
  for (let i = 0; i < 4 && !count('stone_sword'); i++) await w.ctx.supplies.acquire('stone_sword', 1)
  assert.equal(count('stone_sword'), 1, JSON.stringify({ crafted, lines: w.lines }))
  const at = crafted.find(c => c.output === 'minecraft:stone_sword')?.at
  assert.ok(at && placed.some(p => p.x === at.x && p.y === at.y && p.z === at.z), JSON.stringify({ crafted, placed }))
  assert.equal(classifyMineCell(w.plan, at).role, 'vein_candidate')
  assert.equal(recovered.length, placed.length)
  assert.equal(count('crafting_table'), 1)
  assert.equal(w.climbs.length, climbs)
  assert.equal(w.ctx.shared.mineNightHold, undefined)
  // With no table carried, none is made of wood for it: the old way, held at night.
  const other = await inMain(t)
  other.set('crafting_table', 0); other.set('oak_log', 4)
  await other.w.ctx.supplies.acquire('stone_sword', 1)
  assert.equal(other.count('stone_sword'), 0)
  assert.equal(other.placed.length, 0)
  assert.deepEqual(other.w.ctx.shared.mineNightHold, { round: 3, dayTime: 15500 })
})
