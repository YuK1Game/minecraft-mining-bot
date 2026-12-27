'use strict'

// Work of the starter jobs falls due while the Bot stands inside its mine.
// Real Realm 2026-11-24 03:34:34-03:52 JST, plan 4cb5a6d99dac0652de75, feet (9841.52, 31.50, 10094.50) on the last
// floor slab of upper:branch-19-left: the hourly review of the held house repair made the objective 「壊れた本拠点を
// 直します」 and the starter jobs got the player inside the mine. 「真上へ掘る途中で止まりました（0段、
// PILLAR_ASCENT_POSITION_UNCONFIRMED、No safe route found）」 32 times, 「掘る・積む道もありません
// （BUILD_ROUTE_SEARCH_LIMIT・調べたマス 23136〜24000）」 31 times, 「帰還[rmwteige6] をあきらめます … CLIMB_FAILED」,
// 「地上へ出られないため、拠点の家を建てられません」; the feet did not move in eighteen minutes.
// Real: the expedition runtime (dragon-runtime.js: the expedition, its saved record, the goal ledger, the journal),
// the mine's controller, route and ports (requestMine builds the mine here; leaveMine takes the ladder), the
// scaffold hands, navigation and physics.
// Stand-in: test/helpers/branch-mine-world.js answers blocks, positions, placements and the ladder move; the mine
// is its own small plan in flat stone, not the received mine. The starter jobs are not run: the test reads who
// has the player.
// Before: the expedition gave the player away inside the mine (tick() false at once, nothing moved).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { insideMine } = require('../src/modes/mining/mine-location')
const { createDragonRuntime } = require('../src/modes/dragon-runtime')
const { createDragonState } = require('../src/modes/dragon-state')

const turns = async n => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)) }

async function scene (t, house, stage = 'early') {
  const w = createMineWorld(t)
  // The mine is dug until a branch step is under way, the Bot standing in it.
  for (let i = 0; i < 200 && !((w.branch.progress.upper.cursor ?? 0) >= 3 && insideMine(w.ctx, w.branch)); i++) await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 8 })
  assert.ok(insideMine(w.ctx, w.branch), 'the Bot stands inside the mine')
  // Armed, as the Bot is at work: with the table the mine carries, an unarmed Bot would first make a sword.
  w.give('stone_sword')
  const raw = () => ({ ...w.raw, position: w.feet() }), host = () => ({ getLife: () => w.raw.lifecycle, meta: { startGame: { seed: 1 } }, world: { getBlock: w.getBlock } })
  const seed = createDragonState({ root: w.ctx.root, shared: {}, getState: raw, getLife: () => w.raw.lifecycle, getWorldId: () => 1 })
  const record = seed.record()
  record.stage = stage
  Object.assign(record.early, { spawnReady: true, mine: { branch: w.branch } })
  assert.equal(await seed.save(record), true)
  const shared = { playerHouse: house }, lines = [], calls = { early: 0 }
  let at = 1e9
  const rt = createDragonRuntime({ now: () => at, shared, root: w.ctx.root, getBlock: w.getBlock, log: line => lines.push(line), getFeet: w.feet,
    runtime: { ...w.ctx.runtime, raw, host, armor: () => ({ known: true, worn: [] }), inventory: () => w.inv },
    active: () => true, legacyBusy: () => false, legacyIdle: () => true, stopLegacy: () => {}, lifeKey: () => 'a/0', loading: () => false, threatened: () => false,
    stepPorts: signal => ({ ...w.ctx, shared, cancelled: () => signal.aborted, signal, log: line => lines.push(line) }),
    early: async () => { calls.early++; return { done: false, reason: '採掘を続けます。' } } })
  // A step saves its record to disk: the looks go on in real time until `until` holds (20 s at most).
  const run = async until => { let owned; for (const end = Date.now() + 20000; Date.now() < end;) { at += 2000; owned = rt.tick(); await turns(50); await new Promise(resolve => setTimeout(resolve, 5)); if (until(owned)) break } return owned }
  return { w, rt, run, lines, shared, calls }
}
const REPAIR = { origin: { x: 40, y: 70, z: 40 }, done: false, built: true, repair: { state: 'running', since: 1e9 - 1000 } }

test('a later stronghold refit still identifies a commissioned mine for the supervised restart watch', async t => {
  const { w, rt, shared } = await scene(t, REPAIR, 'stronghold')
  const { watchHost, CHECK_MS } = require('../src/runtime/safe-restart')
  const fs = require('node:fs')
  const file = require('node:path').join(w.ctx.root, 'restart-test.json')
  fs.writeFileSync(file, '{}')
  const spot = w.feet()
  let clock = 10000, restarts = 0, busy = true
  shared.restartShelter = () => rt.inMine() ? 'mine' : null
  const host = { shared, log () {}, restart () { restarts++ }, canReload: () => !busy,
    getState: () => ({ ...w.raw, position: { ...w.feet(), y: w.feet().y + 1.62 } }),
    entities: { nearby: () => [] } }
  const watch = watchHost({ host, file, now: () => (clock += CHECK_MS) })
  watch.tick()
  assert.equal(restarts, 0)
  busy = false
  w.setFeet(w.plan.shaft.approach)
  watch.tick()
  assert.equal(restarts, 0)
  w.setFeet(spot)
  w.raw.dimension = 'nether'
  watch.tick()
  assert.equal(restarts, 0)
  w.raw.dimension = 'overworld'
  assert.equal(rt.inMine(), true)
  watch.tick()
  assert.equal(restarts, 1)
  assert.equal(fs.existsSync(file), false)
})

test('the house repair falls due inside the mine: the expedition keeps the player, takes the ladder out, then hands over', async t => {
  const { w, rt, run, lines, calls } = await scene(t, REPAIR)
  assert.equal(rt.objective()?.legacy, true)
  assert.equal(rt.tick(), true, 'inside the mine the player stays with the expedition')
  const owned = await run(owned => owned === false)
  assert.equal(owned, false, 'at the entrance the starter jobs have the player\n' + lines.join('\n'))
  assert.equal(insideMine(w.ctx, w.branch), false)
  assert.ok(w.feet().y >= w.plan.shaft.topY - 0.2, 'the feet are at the surface: ' + JSON.stringify(w.feet()))
  assert.equal(calls.early, 0, 'the early step is not asked while the starter jobs are due')
  assert.ok(lines.some(line => /採掘場からはしごで地上へ出ます/.test(line)), lines.join('\n'))
})

test('outside the mine the starter jobs have the player at once, as before', async t => {
  const { w, rt } = await scene(t, REPAIR)
  w.setFeet({ x: w.plan.shaft.approach.x + 6, y: 70, z: w.plan.shaft.approach.z })
  assert.equal(rt.tick(), false)
})

test('no work of the starter jobs is due: the step inside the mine is the early step, not the way out', async t => {
  const { w, run, calls } = await scene(t, { origin: { x: 40, y: 70, z: 40 }, done: true, built: true })
  const before = w.feet(), climbs = w.climbs.length
  assert.equal(await run(() => calls.early >= 2), true)
  assert.ok(calls.early >= 1, 'the early step is asked')
  assert.deepEqual(w.feet(), before)
  assert.equal(w.climbs.length, climbs)
})

test('mine placement reconciliation runs even while death recovery is active (live 2026-11-27 19:27 JST)', async t => {
  const w = createMineWorld(t)
  const raw = () => ({ ...w.raw, position: w.feet() }), host = () => ({ getLife: () => w.raw.lifecycle, meta: { startGame: { seed: 1 } }, world: { getBlock: w.getBlock } })
  const seed = createDragonState({ root: w.ctx.root, shared: {}, getState: raw, getLife: () => w.raw.lifecycle, getWorldId: () => 1 })
  const record = seed.record()
  Object.assign(record.early, { spawnReady: true, mine: { branch: w.branch } })
  record.recovery = { at: 1e9, cause: 'death', lootChecked: true }
  assert.equal(await seed.save(record), true)
  const shared = { playerHouse: { origin: { x: 40, y: 70, z: 40 }, done: true, built: true } }, lines = []
  let at = 1e9, reconciledCalls = 0
  const rt = createDragonRuntime({ now: () => at, shared, root: w.ctx.root, getBlock: w.getBlock, log: line => lines.push(line), getFeet: w.feet,
    runtime: { ...w.ctx.runtime, raw, host, armor: () => ({ known: true, worn: [] }), inventory: () => w.inv },
    active: () => true, legacyBusy: () => false, legacyIdle: () => true, stopLegacy: () => {}, lifeKey: () => 'a/0', loading: () => false, threatened: () => false,
    stepPorts: signal => ({ ...w.ctx, shared, cancelled: () => signal.aborted, signal, log: line => lines.push(line),
      minePorts: { ...w.ctx.minePorts, reconcilePlacement: async () => { reconciledCalls++; return reconciledCalls === 1 } } }) })
  for (const end = Date.now() + 5000; Date.now() < end && reconciledCalls === 0;) {
    at += 2000; rt.tick(); await turns(50); await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok(reconciledCalls >= 1, 'reconcilePlacement must run ahead of death recovery')
  assert.ok(lines.some(line => /設置の受信を確かめたので/.test(line)), lines.join('\n'))
})

test('unarmed death-recovery gathering crafts a stone sword before re-entering the mine (live 2026-11-27 20:28 JST)', async t => {
  const w = createMineWorld(t)
  // Unarmed inventory with stone + sticks + crafting_table so real supplies.weapon() triggers NOT_MADE.
  w.items.splice(0, w.items.length,
    { slot: 0, name: 'minecraft:cobblestone', count: 16 },
    { slot: 1, name: 'minecraft:stick', count: 4 },
    { slot: 2, name: 'minecraft:crafting_table', count: 1 }
  )
  const raw = () => ({ ...w.raw, position: w.feet() }), host = () => ({ getLife: () => w.raw.lifecycle, meta: { startGame: { seed: 1 } }, world: { getBlock: w.getBlock } })
  const seed = createDragonState({ root: w.ctx.root, shared: {}, getState: raw, getLife: () => w.raw.lifecycle, getWorldId: () => 1 })
  const record = seed.record()
  Object.assign(record.early, { spawnReady: true, mine: { branch: w.branch } })
  record.recovery = { at: 1e9, cause: 'death', lootChecked: true, gather: { name: 'iron_pickaxe', count: 1 } }
  assert.equal(await seed.save(record), true)
  const shared = { playerHouse: { origin: { x: 40, y: 70, z: 40 }, done: true, built: true } }, lines = []
  let at = 1e9
  const rt = createDragonRuntime({ now: () => at, shared, root: w.ctx.root, getBlock: w.getBlock, log: line => lines.push(line), getFeet: w.feet,
    runtime: { ...w.ctx.runtime, raw, host, armor: () => ({ known: true, worn: [] }), inventory: () => w.inv },
    active: () => true, legacyBusy: () => false, legacyIdle: () => true, stopLegacy: () => {}, lifeKey: () => 'a/0', loading: () => false, threatened: () => false,
    stepPorts: signal => ({ ...w.ctx, shared, cancelled: () => signal.aborted, signal, log: line => lines.push(line) }) })
  for (const end = Date.now() + 5000; Date.now() < end && !lines.some(line => /石の剣を作ります/.test(line));) {
    at += 2000; rt.tick(); await turns(50); await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok(lines.some(line => /石の剣を作ります/.test(line)), 'weapon crafting must run before recovery.gather\n' + lines.join('\n'))
})

// Live 2026-12-09 07:21 JST: at the nether stage on the overworld the Bot fought with its diamond pickaxe (no sword,
// cobblestone and sticks carried) and died among skeletons in the mine.
for (const refit of [false, true]) test(refit ? 'a last-use blade is backed up before a Nether recovery resumes its iron order' : 'at the nether stage on the overworld an unarmed Bot makes a stone sword before other work', async t => {
  const w = createMineWorld(t)
  w.items.splice(0, w.items.length,
    { slot: 0, name: 'minecraft:cobblestone', count: 16 },
    { slot: 1, name: 'minecraft:stick', count: 4 },
    { slot: 2, name: 'minecraft:crafting_table', count: 1 }
  )
  const raw = () => ({ ...w.raw, position: w.feet() }), host = () => ({ getLife: () => w.raw.lifecycle, meta: { startGame: { seed: 1 } }, world: { getBlock: w.getBlock } })
  const seed = createDragonState({ root: w.ctx.root, shared: {}, getState: raw, getLife: () => w.raw.lifecycle, getWorldId: () => 1 })
  const record = seed.record()
  Object.assign(record.early, { spawnReady: true, mine: { branch: w.branch } })
  record.stage = 'nether'
  if (refit) {
    w.items.push({ slot: 3, name: 'minecraft:stone_sword', count: 1, durabilityKnown: true, durabilityRemaining: 1 })
    record.recovery = { at: 1e9, cause: 'death', dimension: 'nether', rearm: true, lootChecked: true, gather: { name: 'iron_helmet', count: 1 } }
  }
  assert.equal(await seed.save(record), true)
  const shared = { playerHouse: { origin: { x: 40, y: 70, z: 40 }, done: true, built: true } }, lines = []
  let at = 1e9
  const rt = createDragonRuntime({ now: () => at, shared, root: w.ctx.root, getBlock: w.getBlock, log: line => lines.push(line), getFeet: w.feet,
    runtime: { ...w.ctx.runtime, raw, host, armor: () => ({ known: true, worn: [] }), inventory: () => w.inv },
    active: () => true, legacyBusy: () => false, legacyIdle: () => true, stopLegacy: () => {}, lifeKey: () => 'a/0', loading: () => false, threatened: () => false,
    stepPorts: signal => ({ ...w.ctx, shared, cancelled: () => signal.aborted, signal, log: line => lines.push(line) }) })
  for (const end = Date.now() + 5000; Date.now() < end && !lines.some(line => /石の剣を作ります/.test(line));) {
    at += 2000; rt.tick(); await turns(50); await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok(lines.some(line => /石の剣を作ります/.test(line)), lines.join('\n'))
})
