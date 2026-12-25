'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const model = require('../src/modes/house/waterguard-blueprint')
const { runWaterguard, progressOf } = require('../src/modes/house/waterguard-runtime')
const { liveScope } = require('../src/modes/house/waterguard-journal')
const { waterguardWorld, received, key } = require('./helpers/waterguard-world')
const { MAX_VISIT_PLACEMENTS } = require('../src/modes/house/waterguard-schedule')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { createDragonRuntime } = require('../src/modes/dragon-runtime')
const { createDragonState } = require('../src/modes/dragon-state')

function fixture ({ built = false, ordinary = false } = {}) {
  const w = waterguardWorld(), p = model.plan(w.origin), calls = [], saves = []
  if (!built) w.blocks.clear()
  // Received retaining rim and floor backing; the native fixture does not
  // invent terrain at the blueprint's empty floor positions.
  const floor = new Set(p.floor.map(s => key(s.position)))
  if (built) for (let dx = -1; dx <= 18; dx++) for (let dz = -1; dz <= 17; dz++) {
    const at = { x: w.origin.x + dx, y: w.origin.y, z: w.origin.z + dz }
    if (!floor.has(key(at))) w.set(at, received('cobblestone'))
  }
  let feet = { x: w.origin.x + 13.5, y: w.origin.y + 1, z: w.origin.z + 9.5 }, now = 1000
  const inventory = { known: true, items: [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityRemaining: 90 }, { slot: 1, name: 'minecraft:cobblestone', count: 64 }] }
  const set = (name, n) => {
    const full = 'minecraft:' + name
    inventory.items = inventory.items.filter(row => row.name !== full)
    while (n > 0) { inventory.items.push({ name: full, count: Math.min(64, n) }); n -= 64 }
    inventory.items.forEach((row, slot) => { row.slot = slot })
  }
  const have = name => inventory.items.filter(row => row.name === 'minecraft:' + name).reduce((n, row) => n + row.count, 0)
  const ctx = {
    shared: { waterguardAutoBuild: true, playerDiamondFirst: true, ...(ordinary ? { playerHouse: { origin: { x: 0, y: 64, z: 0 }, done: true, spawn: true } } : {}) },
    memory: { stage: 'early', early: { spawnReady: ordinary } }, root: 'unused', getInventory: () => inventory, getBlock: w.getBlock, getFeet: () => feet,
    runtime: { inventory: () => inventory, raw: () => ({ dimension: 'overworld', profile: 'test', connectionId: 'connection', runtimeEntityId: '1', realm: { id: 'test' } }), armor: () => ({ known: true, worn: [] }) },
    now: () => now, cancelled: () => false, saveMine: async () => { saves.push(structuredClone(ctx.memory.early.waterguard)); return true },
    hands: { walk: async at => { feet = { ...at }; return true } }, goal: { step: id => calls.push(['goal', id]) },
    supplies: { acquire: async (name, target) => { calls.push(['acquire', name, target]); return { done: false, reason: 'requested' } }, station: async () => null },
    house: { why: () => null, chestPair: at => {
      const pair = p.chestPairs.find(pair => pair.some(s => key(s.position) === key(at)))
      return pair && pair.every(s => model.standing(s, w.getBlock)) ? pair.find(s => key(s.position) !== key(at)).position : null
    }, inspectChest: async at => { calls.push(['inspect', { ...at }]); return { status: 'completed', evidence: { slotCount: 54 } } } },
    travelTo: async () => { throw new Error('unexpected travel') }
  }
  const state = progressOf(ctx)
  state.origin = w.origin; state.operational = ordinary; state.adopted = ordinary
  state.verificationScope = liveScope(ctx)
  const execute = async (ctx, s, options) => {
    const item = s.nativeItem ?? model.nativeName(s.item)
    assert.equal(await options.beforeAction({ action: s.kind === 'place' ? 'place' : s.kind, stepId: s.id, position: s.position, item }), true)
    assert.equal(saves.at(-1).pending.stepId, s.id, 'durable intention precedes the server operation')
    calls.push(['place', s.id])
    for (const cell of s.expectedCells) w.set(cell.position, received(cell.nativeItem, model.propertiesFor(cell, { open: false })))
    set(item.replace('minecraft:', ''), have(item.replace('minecraft:', '')) - 1)
    now += 100
    return { status: 'completed', serverConfirmed: true, stepId: s.id }
  }
  return { ctx, state, w, p, calls, saves, inventory, set, have, execute, advance: ms => { now += ms } }
}

// Before the starter first stands no mine is dug, so nothing is held back for one: the request is the starter's own
// batch (64), not that over the mine's 64 (live 2026-12-24 new world: 「cobblestone を準備しています（66/94）」 for half
// of each day, 40 of 233 starter cells after eleven hours).
test('bootstrap ground supply records one bounded request for the starter\'s own batch and places from what returned', async () => {
  const f = fixture()
  f.set('cobblestone', 0)
  let out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_MATERIAL')
  assert.deepEqual(f.state.materialRequest, { name: 'cobblestone', target: 64, active: true })
  assert.deepEqual(f.calls.filter(call => call[0] === 'acquire'), [['acquire', 'cobblestone', 64]])
  assert.equal(f.ctx.waterguardGather, false, 'the first home uses surface stone before it can commission a branch mine')
  assert.equal(f.calls.some(call => call[0] === 'place'), false)
  f.ctx.supplies.acquire = async (name, target) => { f.set(name, target); return { done: true } }
  out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_MATERIAL')
  assert.equal(f.state.materialRequest, undefined)
  out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_PROGRESS')
  assert.equal(f.have('cobblestone'), 63)
  assert.equal(f.state.pending, undefined)
  assert.equal(f.state.confirmedActions, 1)
  assert.equal(f.saves.some(save => save.pending?.stepId.startsWith('ground:')), true)
})

test('a stalled starter stone batch returns with its received stock without pretending the missing stone arrived', async () => {
  const f = fixture()
  f.ctx.shared.expeditionStarterOnly = true
  f.set('cobblestone', 63)
  f.ctx.now = () => 60000
  f.state.materialRequest = { name: 'cobblestone', target: 64, active: true, held: 63, heldAt: 1000 }
  const out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_PARTIAL_BATCH')
  assert.equal(f.state.materialRequest, undefined)
  assert.equal(f.have('cobblestone'), 63)
  assert.equal(f.state.confirmedActions, 0)
  assert.equal(f.calls.some(c => c[0] === 'acquire'), false)
})

test('a saved bucket ingredient request cannot bypass the iron-free starter from the production builder entry', async () => {
  const f = fixture()
  f.set('cobblestone', 0)
  f.state.materialRequest = { name: 'iron_ingot', target: 9, active: true }
  const out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_MATERIAL')
  assert.equal(f.state.origin.constructionStage, 'starter')
  assert.equal(f.state.operational, false)
  assert.equal(f.calls.some(call => call[0] === 'acquire' && ['iron_ingot', 'raw_iron', 'bucket', 'water_bucket'].includes(call[1])), false)
  assert.equal(f.state.starter.deferredRequest.name, 'iron_ingot')
  assert.equal(f.state.materialRequest.name, 'cobblestone')
})

test('an unfinished diamond request is kept, and a fulfilled persistent request no longer blocks the building batch', async () => {
  const f = fixture()
  f.set('diamond', 1)
  const branch = { request: { resource: 'diamond', targetHeld: 3, layer: 'lower' }, progress: { lower: { cursor: 42 } } }
  f.ctx.memory.early.mine = { branch }
  f.state.materialRequest = { name: 'cobblestone', target: 128, active: true }
  const before = JSON.stringify(branch)
  assert.equal(await runWaterguard(f.ctx, { execute: f.execute }), null)
  assert.equal(f.calls.length, 0)
  assert.equal(JSON.stringify(branch), before)
  f.set('diamond', 3)
  assert.equal((await runWaterguard(f.ctx, { execute: f.execute })).code, 'WATERGUARD_MATERIAL')
  assert.deepEqual(f.calls[0], ['acquire', 'cobblestone', 128])
  assert.equal(branch.progress.lower.cursor, 42)
  f.calls.length = 0
  branch.request.delivered = true
  f.set('diamond', 0)
  assert.equal((await runWaterguard(f.ctx, { execute: f.execute })).code, 'WATERGUARD_MATERIAL')
  assert.deepEqual(f.calls[0], ['acquire', 'cobblestone', 128], 'a consumed, already-delivered diamond batch is not an unfinished request')
})

test('a new pair is completed and receives 54 slots after the visit budget, then yields before the next pair', async () => {
  const f = fixture({ built: true, ordinary: true }), pairs = f.p.chestPairs
  f.state.verifiedPairs = pairs.slice(0, 2).map(pair => ({ ...pair[0].position }))
  for (const pair of pairs.slice(2)) for (const s of pair) f.w.set(s.position, received('air'))
  f.set('chest', 2)
  f.state.visit = { startedAt: 1000, activeMs: 0, placed: MAX_VISIT_PLACEMENTS - 1, exhausted: false }
  f.state.wasAway = false
  let out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_PROGRESS')
  assert.equal(f.state.visit.exhausted, true)
  assert.equal(f.state.pendingUnit, pairs[2].id)
  assert.equal(model.standing(pairs[2][0], f.w.getBlock), true)
  assert.equal(model.standing(pairs[2][1], f.w.getBlock), false)
  out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_PROGRESS')
  assert.equal(f.have('chest'), 0)
  assert.equal(model.standing(pairs[2][1], f.w.getBlock), true)
  assert.equal(f.calls.some(call => call[0] === 'inspect'), false)
  out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_VERIFY_STORAGE')
  assert.equal(f.state.pendingUnit, undefined)
  assert.equal(f.state.verifiedPairs.length, 3)
  assert.equal(f.calls.filter(call => call[0] === 'inspect').length, 1)
  assert.equal(await runWaterguard(f.ctx, { execute: f.execute }), null)
  assert.equal(model.standing(pairs[3][0], f.w.getBlock), false)
})

test('one chest alone cannot start a new pair or break the mining carry reserve', async () => {
  const f = fixture({ built: true, ordinary: true }), pairs = f.p.chestPairs
  f.state.verifiedPairs = pairs.slice(0, 2).map(pair => ({ ...pair[0].position }))
  for (const pair of pairs.slice(2)) for (const s of pair) f.w.set(s.position, received('air'))
  f.set('chest', 1)
  assert.equal(await runWaterguard(f.ctx, { execute: f.execute }), null)
  assert.equal(f.calls.some(call => call[0] === 'place' || call[0] === 'acquire'), false)
  assert.equal(f.have('chest'), 1)
  assert.equal(f.have('cobblestone'), 64)
})

test('received damage to core living facilities is repaired even after the ordinary visit budget', async () => {
  const f = fixture({ built: true, ordinary: true })
  f.state.verifiedPairs = f.p.chestPairs.map(pair => ({ ...pair[0].position }))
  f.state.visit = { startedAt: 1000, activeMs: 180000, placed: MAX_VISIT_PLACEMENTS, exhausted: true }
  f.state.wasAway = false
  const table = f.p.placements.find(step => step.item === 'crafting_table')
  f.w.set(table.position, received('air'))
  f.set('crafting_table', 1)
  const out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_PROGRESS')
  assert.equal(model.standing(table, f.w.getBlock), true)
  assert.equal(f.have('crafting_table'), 0)
})

test('unconfirmed 27-slot or wrong-pair evidence holds the next adjacent pair', async () => {
  const f = fixture({ built: true, ordinary: true }), pairs = f.p.chestPairs
  f.state.verifiedPairs = pairs.slice(0, 2).map(pair => ({ ...pair[0].position }))
  for (const pair of pairs.slice(3)) for (const s of pair) f.w.set(s.position, received('air'))
  f.set('chest', 2)
  f.ctx.house.inspectChest = async () => ({ status: 'completed', evidence: { slotCount: 27 } })
  let out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_VERIFY_STORAGE')
  assert.equal(f.state.verifiedPairs.length, 2)
  assert.equal(model.standing(pairs[3][0], f.w.getBlock), false)
  f.ctx.house.inspectChest = async () => ({ status: 'completed', evidence: { slotCount: 54 } })
  f.ctx.house.chestPair = () => ({ x: 1, y: 2, z: 3 })
  out = await runWaterguard(f.ctx, { execute: f.execute })
  assert.equal(out.code, 'WATERGUARD_VERIFY_STORAGE')
  assert.equal(model.standing(pairs[3][0], f.w.getBlock), false)
})

test('the actual expedition lets a home-capacity hold verify the new pair before another mine deposit attempt', async t => {
  const f = fixture({ built: true, ordinary: true }), mine = createMineWorld(t), lines = []
  const branch = { ...mine.branch, plan: { ...mine.plan, scope: { ...mine.plan.scope, realmId: 'test' } }, homeCapacityPending: true, capacityDestination: 'home' }
  f.ctx.memory.early.mine = { branch }
  f.state.verifiedPairs = f.p.chestPairs.slice(0, 2).map(pair => ({ ...pair[0].position }))
  const lifecycle = { deathId: 0 }
  const raw = () => ({ profile: 'test', realm: { id: 'test' }, dimension: 'overworld', connectionId: 'connection', startedAt: 'start', runtimeEntityId: '1',
    lifecycle, health: 20, phase: 'spawned', position: f.ctx.getFeet(), inventory: f.inventory })
  const host = () => ({ getLife: () => lifecycle, meta: { startGame: { seed: 1 } } })
  f.ctx.runtime = { ...f.ctx.runtime, raw, host }
  f.ctx.operations = {}
  f.state.verificationScope = liveScope(f.ctx)
  const seed = createDragonState({ root: mine.ctx.root, shared: {}, getState: raw, getLife: () => lifecycle, getWorldId: () => 1 })
  const record = seed.record()
  Object.assign(record.early, f.ctx.memory.early)
  assert.equal(await seed.save(record), true)
  let deposits = 0, dropped = 0
  const rt = createDragonRuntime({ root: mine.ctx.root, shared: f.ctx.shared, runtime: f.ctx.runtime, getBlock: f.ctx.getBlock, getFeet: f.ctx.getFeet,
    active: () => true, loading: () => false, threatened: () => false, legacyBusy: () => false, legacyIdle: () => true, stopLegacy () {}, lifeKey: () => 'connection/0', now: () => 1000,
    log: line => lines.push(line), stepPorts: signal => ({ ...f.ctx, signal, cancelled: () => signal.aborted,
      drop: async () => { dropped++; throw new Error('the pair must be finished before discarding') },
      minePorts: { storage: { depositHome: async () => { deposits++; return { status: 'blocked', code: 'MINE_HOME_STORAGE_FULL_OR_UNKNOWN' } } } }
    }) })
  assert.equal(rt.tick(), true)
  await rt.settled()
  assert.equal(f.calls.filter(call => call[0] === 'inspect').length, 1, lines.join('\n'))
  assert.equal(rt.record().early.waterguard.verifiedPairs.length, 3)
  assert.equal(deposits, 0)
  assert.equal(dropped, 0)
  assert.equal(rt.record().early.mine.branch.homeCapacityPending, true, 'only the subsequent received deposit clears the mining capacity debt')
})

// Live 2026-12-01 15:37-15:47 JST: the armour done, the objective the base's expansion, the mine's order closed, the Bot
// out by the shaft, and a corridor left unfinished. Before: the build gave way to the corridor on every look.
test('out of the mine under the base objectives the build does not wait for an unfinished corridor', () => {
  const { mineHolds } = require('../src/modes/house/waterguard-mine-hold')
  const corridor = { segmentTask: { id: 'upper:branch-90-left:12' } }, vein = { vein: { id: 'v' } }
  for (const objective of ['base', 'base_finish']) {
    assert.equal(mineHolds({ inMine: false, branch: corridor, objective }), false)
    assert.equal(mineHolds({ inMine: false, branch: vein, objective }), false)
    assert.equal(mineHolds({ inMine: true, branch: corridor, objective }), true, 'never from inside the mine')
    assert.equal(mineHolds({ inMine: false, branch: { pendingAction: { kind: 'place' } }, objective }), true, 'nor over an unconfirmed placement')
  }
  assert.equal(mineHolds({ inMine: false, branch: corridor, objective: 'diamond_kit' }), true, 'the mine at work closes its corridor first')
  assert.equal(mineHolds({ inMine: false, branch: vein, objective: 'iron_pickaxe' }), true)
  assert.equal(mineHolds({ inMine: false, branch: {}, objective: 'diamond_kit' }), false)
  assert.equal(mineHolds({ inMine: false, branch: undefined, objective: 'base_finish' }), false)
})

// Live 2026-12-02 22:33-22:43 JST: three curbs at y 81 whose stands were never reached (PLACEMENT_UNREACHED x3) held the
// whole build on B0, no placement for ten minutes and more.
test('a curb not reached three times holds only its own wall, not the build', async () => {
  const f = fixture({ built: true, ordinary: true }), step = f.p.byId.get('water:wall-0-1-0')
  const run = { known: true, name: 'minecraft:flowing_water', boundingBox: 'empty', properties: { liquid_depth: 1 }, extra: [] }
  const cells = model.spillCells(step, () => ({ known: true, name: 'minecraft:air', extra: [] }), f.p).map(c => c.position)
  for (const c of cells) f.w.set(c, run)
  const allVerified = x => { x.state.verifiedPairs = x.p.chestPairs.map(pair => ({ ...pair[0].position })) }
  allVerified(f)
  const first = await runWaterguard(f.ctx, { execute: f.execute, force: true })
  assert.equal(f.state.stage, 'B0', JSON.stringify(first))
  const g = fixture({ built: true, ordinary: true })
  for (const c of cells) g.w.set(c, run)
  allVerified(g)
  for (const c of cells) g.state.failures[`ground:${key(c)}`] = { tries: 3, code: 'WATERGUARD_PLACEMENT_UNREACHED', at: Date.now() }
  const held = await runWaterguard(g.ctx, { execute: g.execute, force: true })
  assert.notEqual(g.state.stage, 'B0', JSON.stringify(held))
  assert.equal(g.calls.some(call => call[0] === 'place' && call[1].startsWith('ground:')), false, JSON.stringify(g.calls))
})

// Live 2026-12-08 15:18-15:23 JST: four ground cells by the outer door of the working base, none with a stand, were tried in
// turn every two seconds for five minutes. On a working base a ground cell missed three times waits ten minutes.
test('on a working base a ground cell missed three times is set aside for ten minutes; before the base works it is not', () => {
  const { restGroundMisses } = require('../src/modes/house/waterguard-runtime')
  const now = 10_000_000, steps = [{ id: 'ground:1,64,1', kind: 'ground' }, { id: 'ground:2,64,1', kind: 'ground' }, { id: 'cut:3,65,1', kind: 'cut' }]
  const failures = { 'ground:1,64,1': { tries: 3, at: now - 60000 }, 'ground:2,64,1': { tries: 3, at: now - 11 * 60000 }, 'cut:3,65,1': { tries: 3, at: now } }
  assert.deepEqual(restGroundMisses(steps, { operational: true, failures }, now).map(s => s.id), ['ground:2,64,1', 'cut:3,65,1'])
  assert.deepEqual(restGroundMisses(steps, { done: true, failures }, now).map(s => s.id), ['ground:2,64,1', 'cut:3,65,1'])
  assert.equal(restGroundMisses(steps, { operational: false, failures }, now).length, 3)
})

// Live 2026-12-04 09:02-09:15 JST (.local/incidents/inside-0902-0915.log): a missing dry wall block holding water
// flooded the porch while surface levelling (prep) and hungry food-search loops kept leak repair from running.
test('urgentLeakOnly plugs a flooded dry wall ahead of prep/food and yields when cobble is unavailable or retries are spent', async () => {
  const f = fixture({ built: true, ordinary: true })
  f.set('cobblestone', 128)
  f.state.verifiedPairs = f.p.chestPairs.map(pair => ({ ...pair[0].position }))
  const leak = f.p.steps.find(s => s.kind === 'place' && s.expectedCells?.length === 1 && s.expectedCells[0].shape === 'full_block' && !s.expectedCells[0].state?.waterlogged && s.nativeItem === 'minecraft:cobblestone')
  assert.ok(leak, 'blueprint has a dry cobblestone full-block step')
  f.w.set(leak.position, received('water', { liquid_depth: 0 }))
  // Also add an ordinary site prep dirt block on the perimeter; the leak must still go first.
  const prepCut = { x: f.w.origin.x - 1, y: f.w.origin.y + 1, z: f.w.origin.z }
  f.w.set(prepCut, received('dirt'))

  const plugged = await runWaterguard(f.ctx, { execute: f.execute, urgentLeakOnly: true })
  assert.equal(plugged?.code, 'WATERGUARD_PROGRESS')
  assert.deepEqual(f.calls.filter(call => call[0] === 'place'), [['place', leak.id]])

  // Once the leak is sealed, urgentLeakOnly returns null rather than running ordinary prep or build work.
  assert.equal(await runWaterguard(f.ctx, { execute: f.execute, urgentLeakOnly: true }), null)

  // With no cobblestone in hand, urgentLeakOnly returns null without commissioning a gather request.
  const g = fixture({ built: true, ordinary: true })
  g.state.verifiedPairs = g.p.chestPairs.map(pair => ({ ...pair[0].position }))
  g.w.set(leak.position, received('water', { liquid_depth: 0 }))
  g.set('cobblestone', 0)
  assert.equal(await runWaterguard(g.ctx, { execute: g.execute, urgentLeakOnly: true }), null)
  assert.equal(g.state.materialRequest, undefined)

  // After 3 recent failures on the leak, urgentLeakOnly yields until the 60s retry window elapses.
  g.set('cobblestone', 128)
  g.state.failures[leak.id] = { tries: 3, code: 'WATERGUARD_PLACEMENT_UNREACHED', at: g.ctx.now() }
  assert.equal(await runWaterguard(g.ctx, { execute: g.execute, urgentLeakOnly: true }), null)
  g.advance(60000)
  const retried = await runWaterguard(g.ctx, { execute: g.execute, urgentLeakOnly: true })
  assert.equal(retried?.code, 'WATERGUARD_PROGRESS')
})

// Live 2026-12-04 09:28-09:38 JST (.local/incidents/porch-stuck-0928-0945.log): at hunger 6 (health 19.1, no food)
// the expedition looped on food searches without ever calling urgentLeakOnly because the guard required hunger > 6.
// Leak repair must still run ahead of food search at hunger 6 (> 0), yielding only at starvation damage (hunger <= 0).
test('dragon-runtime runs urgentLeakOnly ahead of food search at hunger 6 and yields at hunger 0', async t => {
  const wgPath = require.resolve('../src/modes/house/waterguard-runtime')
  const origRun = require(wgPath).runWaterguard
  const runCase = async hunger => {
    const f = fixture({ built: true, ordinary: true }), mine = createMineWorld(t)
    const lifecycle = { deathId: 0 }
    const raw = () => ({
      profile: 'test', realm: { id: 'test' }, dimension: 'overworld', connectionId: 'connection', startedAt: 'start',
      runtimeEntityId: '1', lifecycle, health: 19.1, phase: 'spawned', position: f.ctx.getFeet(), inventory: f.inventory
    })
    const host = () => ({ getLife: () => lifecycle, meta: { startGame: { seed: 1 } } })
    f.ctx.runtime = { ...f.ctx.runtime, raw, host }
    f.ctx.operations = { food: { snapshot: () => ({ hunger }), preview: () => ({ ready: false }) } }
    f.state.verifiedPairs = f.p.chestPairs.map(pair => ({ ...pair[0].position }))
    f.state.verificationScope = liveScope(f.ctx)
    const seed = createDragonState({ root: mine.ctx.root, shared: {}, getState: raw, getLife: () => lifecycle, getWorldId: () => 1 })
    const record = seed.record()
    Object.assign(record.early, f.ctx.memory.early)
    assert.equal(await seed.save(record), true)

    let urgentCalls = 0
    require(wgPath).runWaterguard = async (_ctx, opts = {}) => {
      if (opts.urgentLeakOnly) {
        urgentCalls++
        return { phase: 'working', done: false, reason: 'leak', code: 'WATERGUARD_PROGRESS' }
      }
      return null
    }
    try {
      const rt = createDragonRuntime({
        root: mine.ctx.root, shared: f.ctx.shared, runtime: f.ctx.runtime, getBlock: f.ctx.getBlock, getFeet: f.ctx.getFeet,
        active: () => true, loading: () => false, threatened: () => false, legacyBusy: () => false, legacyIdle: () => true,
        stopLegacy () {}, lifeKey: () => 'connection/0', now: () => 1000, log () {},
        stepPorts: signal => ({ ...f.ctx, signal, cancelled: () => signal.aborted })
      })
      assert.equal(rt.tick(), true)
      await rt.settled()
      return { urgentCalls, foodTrip: f.ctx.shared.dragonFoodTrip === true }
    } finally {
      require(wgPath).runWaterguard = origRun
    }
  }
  assert.deepEqual(await runCase(6), { urgentCalls: 1, foodTrip: true }, 'hunger 6 (above starvation) plugs urgent leak before food search')
  assert.deepEqual(await runCase(0), { urgentCalls: 0, foodTrip: true }, 'hunger 0 (starvation) yields to food search first')
})

// Live 2026-12-04 18:20 JST: water:stairs-4-1-12 had a carried water_bucket so allowGather:false always returned ready,
// starving the remaining 4 zero-failure steps (torch-13, dry_slab-12-8-10, dry_slab-15-8-10, roof-torch-12) whose
// materials were at or below the mining carry reserve (torch 32, cobblestone_slab 127, cobblestone 63).
test('a more-failed waterlog step with a bucket in hand does not starve fresher steps needing material preparation', async () => {
  const f = fixture({ built: true, ordinary: true })
  f.state.verifiedPairs = f.p.chestPairs.map(pair => ({ ...pair[0].position }))
  f.ctx.shared.playerHouse = { origin: f.w.origin, done: true, spawn: true, repair: { state: 'running' } }
  const stairStep = f.p.byId.get('stairs-4-1-12')
  const stairCell = stairStep.expectedCells[0]
  f.w.set(stairStep.position, received(stairCell.nativeItem, model.propertiesFor(stairCell, { open: false })))
  for (const id of ['torch-13', 'dry_slab-12-8-10', 'dry_slab-15-8-10', 'roof-torch-12']) {
    f.w.set(f.p.byId.get(id).position, received('air'))
  }
  f.set('water_bucket', 1)
  f.set('torch', 32)
  f.set('cobblestone_slab', 127)
  f.set('cobblestone', 63)
  f.state.failures['water:stairs-4-1-12'] = { tries: 1, code: 'WATERGUARD_USE_UNREACHED', at: 900 }

  const executed = []
  const out = await runWaterguard(f.ctx, {
    execute: async (_ctx, step) => {
      executed.push(step.id)
      return { status: 'blocked', code: 'WATERGUARD_USE_UNREACHED', retrySafe: true, stepId: step.id }
    }
  })
  assert.deepEqual(executed, [], 'failed water:stairs-4-1-12 must not preempt fresher steps')
  assert.equal(out.code, 'WATERGUARD_MATERIAL')
})
