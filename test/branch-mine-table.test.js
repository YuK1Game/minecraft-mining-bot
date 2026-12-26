'use strict'

// Live 2026-12-25 08:40-11:05 JST (plan 3ca68b347d83f0d158a9, Y48): in five of the eight nights the Bot stood in its
// mine for 5 to 9 of the night's 10 minutes. Four began on 「← stone_pickaxe 0/1」 and 「採掘場の入口へ戻り、必要な資材を
// 補給します」: the stone pickaxe for the rock was made only at a table on the surface, and the climb to it is held from
// dusk to morning (mine-night.js). The table now goes into the corridor's wall beside the Bot (mining/mine-table.js).
// Real: the mine's ports (mine-tools.js, mine-supplies.js), createDragonSupplies (its station and table craft), the
// storage ports, the open-stand rule, the controller that brings the Bot into its main. Stand-in: the peer of
// helpers/branch-mine-world.js, and below the table's placement, the crafts and the workstation pickup it answers.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { insideMine } = require('../src/modes/mining/mine-location')
const { classifyMineCell } = require('../src/modes/mining/mine-geometry')
const { createMineTable, levelOf, REST_MS } = require('../src/modes/mining/mine-table')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')

const NIGHT = { overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 3 * 24000 + 15500 } }
const REQUEST = { resource: 'raw_iron', targetHeld: 8 }
const RECIPES = {
  'minecraft:stone_pickaxe': [{ cobblestone: 3, stick: 2 }, 1, true],
  'minecraft:stone_sword': [{ cobblestone: 2, stick: 1 }, 1, true],
  'minecraft:diamond_sword': [{ diamond: 2, stick: 1 }, 1, true],
  'minecraft:cobblestone_slab': [{ cobblestone: 3 }, 6, true],
  'minecraft:ladder': [{ stick: 7 }, 3, true],
  'minecraft:chest': [{ oak_planks: 8 }, 1, true],
  'minecraft:stick': [{ oak_planks: 2 }, 4, false],
  'minecraft:oak_planks': [{ oak_log: 1 }, 4, false],
  'minecraft:crafting_table': [{ oak_planks: 4 }, 1, false]
}

// The Bot at the far end of its main (Y66 over the slab floor), every step up to the first branch done.
async function inMain (t) {
  const w = createMineWorld(t)
  for (let i = 0; i < 300 && !((w.branch.progress.upper.cursor ?? 0) >= 4 && insideMine(w.ctx, w.branch)); i++) await requestMine(w.ctx, REQUEST)
  assert.ok(insideMine(w.ctx, w.branch), 'the Bot stands inside the mine')
  assert.equal(classifyMineCell(w.plan, { x: Math.floor(w.feet().x), y: levelOf(w.feet()), z: Math.floor(w.feet().z) }).role, 'main')
  const count = name => w.items.filter(i => i.name === 'minecraft:' + name).reduce((n, i) => n + i.count, 0)
  const set = (name, n) => { for (const row of w.items.filter(i => i.name === 'minecraft:' + name)) row.count = 0; if (n > 0) w.give(name, n) }
  // The peer's answers to the table: a placement of the held block, the crafts in the bag's grid and at an open table,
  // and the pickup of a placed table (player-workstation-runtime.js recoverAt/recoverNearby).
  const ops = w.ctx.operations, placed = [], crafted = [], recovered = []
  let open = null
  const take = (name, n) => {
    for (const row of w.items.filter(i => i.name === 'minecraft:' + name && i.count > 0)) { const k = Math.min(row.count, n); row.count -= k; n -= k; if (!n) return }
    throw Error('missing ' + name)
  }
  ops.crafting.openInventory = async () => { open = { table: false } }
  ops.crafting.craft = async (output, { times = 1 } = {}) => {
    const [base, per, table] = RECIPES[output] ?? []
    const parts = output === 'minecraft:stone_pickaxe' && w.ctx.runtime.deepPickRecipe?.() && count('cobblestone') < 3
      ? { cobbled_deepslate: 3, stick: 2 } : base
    if (!parts) throw Error('no recipe ' + output)
    if (table && open?.table !== true) throw Error('作業台を開いていません')
    for (let i = 0; i < times; i++) {
      for (const [name, n] of Object.entries(parts)) take(name, n)
      // A tool is its own slot, with its received wear.
      if (/_(?:pickaxe|sword)$/.test(output)) {
        const slot = Array.from({ length: 36 }, (_, k) => k).find(k => !w.items.some(item => item.slot === k && item.count > 0))
        w.items.push({ slot, name: output, count: 1, durabilityKnown: true, durabilityRemaining: 131, durabilityUsed: 0 })
      } else w.give(output.replace('minecraft:', ''), per)
    }
    crafted.push({ output, times, at: open?.at ?? null })
    return { output: { name: output, count: per * times } }
  }
  const close = ops.crafting.closeContainer
  ops.crafting.closeContainer = () => { open = null; close() }
  ops.interactions.openCraftingTable = async at => {
    if (w.getBlock(at.x, at.y, at.z).name !== 'minecraft:crafting_table') throw Error('作業台がありません')
    open = { table: true, at: { ...at } }
  }
  ops.interactions.placeBlock = async ({ position, slot }) => {
    const row = w.items.find(i => i.slot === slot && i.count > 0)
    if (!row) throw Error('no held item')
    row.count--
    w.put(position, row.name.replace('minecraft:', ''))
    placed.push({ ...position, name: row.name })
    return { position: { ...position } }
  }
  const pick = async p => {
    if (w.getBlock(p.x, p.y, p.z).name !== 'minecraft:crafting_table') return { phase: 'deferred', code: 'STATION_NOT_OWNED' }
    w.put(p, 'air'); w.give('crafting_table'); recovered.push({ ...p })
    return { phase: 'completed' }
  }
  ops.playerWorkstations = { recoverAt: pick, recoverNearby: async () => { const out = []; for (const p of placed) if (w.getBlock(p.x, p.y, p.z).name === 'minecraft:crafting_table') out.push(await pick(p)); return out } }
  w.ctx.walk = to => w.ctx.hands.walk(to)
  w.ctx.supplies = createDragonSupplies(w.ctx)
  w.ctx.shared.worldClocks = NIGHT
  return { w, count, set, placed, crafted, recovered }
}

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
