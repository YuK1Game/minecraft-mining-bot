'use strict'

// Live 2026-12-25 08:32 JST, received clock about 15500: the Bot climbed its shaft from Y48 at night, came out among
// zombies a few blocks from the shaft's top with no armour and died in four seconds; the walk back to the drops died
// again to a skeleton, and the stone pickaxes, the iron ingot and the bucket were lost. From inside a mine at night the
// way out now waits for the morning (mining/mine-night.js), and the expedition waits in the mine with a DAWN wait.
// Real: requestMine (mine-controller.js), leaveMine (mine-route.js), the expedition runtime (dragon-runtime.js).
// Stand-in: test/helpers/branch-mine-world.js answers blocks, positions, placements and the ladder move.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { leaveMine } = require('../src/modes/mining/mine-route')
const { insideMine } = require('../src/modes/mining/mine-location')
const { hold, held } = require('../src/modes/mining/mine-night')
const { createDragonRuntime } = require('../src/modes/dragon-runtime')
const { createDragonState } = require('../src/modes/dragon-state')

const clock = time => ({ overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time } })
const turns = async n => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)) }

async function inside (t) {
  const w = createMineWorld(t)
  for (let i = 0; i < 200 && !((w.branch.progress.upper.cursor ?? 0) >= 3 && insideMine(w.ctx, w.branch)); i++) await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 8 })
  assert.ok(insideMine(w.ctx, w.branch), 'the Bot stands inside the mine')
  return w
}

test('inside the mine at night the way out waits for the morning, and by day it climbs out', async t => {
  const w = await inside(t)
  const before = w.feet(), climbs = w.climbs.length, waits = []
  w.ctx.goal = { ...w.ctx.goal, wait: code => waits.push(code) }
  w.ctx.shared.worldClocks = clock(3 * 24000 + 15500)
  const out = await leaveMine(w.ctx, w.branch)
  assert.equal(out.status, 'blocked'); assert.equal(out.code, 'MINE_NIGHT_HOLD'); assert.equal(out.retry.kind, 'time')
  assert.deepEqual(w.feet(), before)
  assert.equal(w.climbs.length, climbs)
  assert.deepEqual(waits, ['DAWN'])
  assert.deepEqual(w.ctx.shared.mineNightHold, { round: 3, dayTime: 15500 })
  assert.deepEqual(held(w.ctx), { phase: 'waiting', reason: '夜のため、採掘場の中で朝を待ちます。', wait: { code: 'DAWN' } })
  // The morning lets the note go, and the way out climbs.
  w.ctx.shared.worldClocks = clock(4 * 24000 + 100)
  assert.equal(held(w.ctx), null)
  assert.equal(w.ctx.shared.mineNightHold, undefined)
  const activities = []
  w.ctx.activity = reason => activities.push(reason)
  const day = await leaveMine(w.ctx, w.branch)
  assert.equal(day.status, 'completed', JSON.stringify(day))
  assert.ok(activities.some(a => /はしご.*Y70.*上/.test(a)), JSON.stringify(activities))
  assert.equal(insideMine(w.ctx, w.branch), false)
})

test('a night hold on a corrected ladder descent resumes only the same-life move to the confirmed underground landing', async t => {
  const w = await inside(t), { ctx, branch } = w
  const { workAtNight } = require('../src/modes/mining/mine-night-work')
  const ladder = w.plan.shaft.ladder
  const to = w.plan.shaft.landings.find(p => p.layer === 'upper').stand
  const from = { ...w.feet(), y: w.plan.shaft.topY }
  const climbs = w.climbs.length
  // The corrected pose is received mid-rung, before the fixture's
  // standard twenty settling ticks. The shaft here faces east.
  const correction = { x: ladder.x + 0.4875, y: from.y - 0.86, z: ladder.z + 0.42 }
  ctx.getFeet = () => w.climbs.length === climbs ? correction : w.feet()
  ctx.shared.worldClocks = clock(15500)
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.runtime.hostiles = () => []
  branch.request = { resource: 'diamond', layer: 'lower', requester: 'stronghold', targetHeld: 3 }
  ctx.shared.mineFetch = { name: 'flint', mine: branch, target: 5, isBranch: true }
  branch.intent = { kind: 'ladder_move', from, to, liveScope: 'old' }
  assert.equal((await leaveMine(ctx, branch)).code, 'MINE_NIGHT_HOLD')
  assert.equal(await workAtNight(ctx), null)
  branch.intent.liveScope = branch.activeScope
  branch.intent.to = from
  assert.equal(await workAtNight(ctx), null, 'never follow an exit at night')
  branch.intent.to = to
  assert.equal(await workAtNight(ctx, { danger: true }), null)
  assert.equal(w.climbs.length, climbs)
  const out = await workAtNight(ctx)
  assert.equal(out?.result?.status, 'completed', JSON.stringify(out))
  assert.equal(w.climbs.length, climbs + 1)
  assert.equal(ctx.shared.mineNightHold, undefined)
  assert.equal(ctx.shared.mineFetch.name, 'flint')
  assert.ok(insideMine(ctx, branch))
  assert.equal((await leaveMine(ctx, branch)).code, 'MINE_NIGHT_HOLD')
})

test('an outpost fetch takes only outstanding iron in the nearby chest, respecting empty slots and the current equipment', async t => {
  const w = await inside(t), { ctx, branch } = w
  const { tripStock } = require('../src/modes/mining/mine-trip-stock')
  const { reachStorage } = require('../src/modes/mining/mine-stock')
  const { count, key } = require('../src/modes/mining/mine-common')
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.runtime.armor = () => ({ known: true, worn: [], offhand: { name: 'minecraft:shield', count: 1 } })
  for (const item of ['iron_helmet', 'iron_leggings', 'iron_chestplate', 'water_bucket', 'bucket']) w.give(item)
  const reached = await reachStorage(ctx, branch, 'upper')
  assert.equal(reached.status, 'completed')
  const pair = w.plan.storage[0].pairs.find(p => p.positions.some(b =>
    Math.hypot(b.x + 0.5 - w.feet().x, b.y - w.feet().y, b.z + 0.5 - w.feet().z) <= 3))
  assert.ok(pair)
  const slots = w.boxes.get(pair.id)
  Object.assign(slots[1], { name: 'minecraft:iron_ingot', count: 3 })
  Object.assign(slots[2], { name: 'minecraft:raw_iron', count: 12 })
  ctx.shared.playerChestMemory.seen.set(key(pair.positions[0]), slots)
  const withdraw = ctx.minePorts.storage.withdraw
  ctx.minePorts.storage.withdraw = async () => ({ status: 'completed', serverConfirmed: true })
  assert.equal(await tripStock(ctx, branch, 'upper'), 0, 'an unchanged bag is not a gain')
  ctx.minePorts.storage.withdraw = withdraw
  assert.equal(await tripStock(ctx, branch, 'upper'), 7)
  assert.equal(count(ctx, 'iron_ingot'), 3)
  assert.equal(count(ctx, 'raw_iron'), 4)
  assert.equal(slots[2].count, 8)
  assert.equal(await tripStock(ctx, branch, 'upper'), 0)
})

test('one overnight shaft observation may ask for missing deep sections but cannot claim terrain, move, or extend the plan', async t => {
  const w = await inside(t), { ctx } = w
  const { observeBelow } = require('../src/modes/mining/mine-night')
  const pos = w.feet(), before = structuredClone(w.branch), seen = []
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.goal = { key: 'early.diamond_kit' }
  ctx.shared.worldClocks = clock(3 * 24000 + 15500)
  ctx.getBlock = (x, y, z) => y < -16 ? { known: false } : w.getBlock(x, y, z)
  ctx.minePorts.observe = async ({ cells }) => { seen.push(...cells); return { status: 'blocked', code: 'MINE_TERRAIN_REQUESTED' } }
  await observeBelow(ctx)
  assert.equal(seen.length, 0)
  hold(ctx)
  await observeBelow(ctx)
  assert.ok(seen.some(p => p.y <= -49))
  assert.ok(seen.every(p => p.y < -16 && p.y >= -64))
  assert.ok(seen.length <= 24)
  const requested = seen.length
  await observeBelow(ctx)
  assert.equal(seen.length, requested)
  assert.equal(held(ctx).wait.code, 'DAWN')
  assert.deepEqual(w.feet(), pos)
  assert.deepEqual(w.branch, before)
})

test('nothing is held before dusk, with no received clock, out of the overworld, or for a note of an earlier night', async t => {
  const w = await inside(t)
  w.ctx.shared.worldClocks = clock(11499)
  assert.equal(hold(w.ctx), null)
  w.ctx.shared.worldClocks = {}
  assert.equal(hold(w.ctx), null)
  w.ctx.shared.worldClocks = clock(15000)
  const nether = { ...w.ctx, runtime: { ...w.ctx.runtime, mineState: () => ({ ...w.ctx.runtime.mineState(), dimension: 'nether' }) } }
  assert.equal(hold(nether), null)
  w.ctx.shared.mineNightHold = { round: 0, dayTime: 15000 }
  w.ctx.shared.worldClocks = clock(24000 + 15000)
  assert.equal(held(w.ctx), null)
  assert.equal(w.ctx.shared.mineNightHold, undefined)
})

async function expedition (t, w, shared) {
  const raw = () => ({ ...w.raw, position: w.feet() }), host = () => ({ getLife: () => w.raw.lifecycle, meta: { startGame: { seed: 1 } }, world: { getBlock: w.getBlock } })
  const seed = createDragonState({ root: w.ctx.root, shared: {}, getState: raw, getLife: () => w.raw.lifecycle, getWorldId: () => 1 })
  const record = seed.record()
  Object.assign(record.early, { spawnReady: true, mine: { branch: w.branch } })
  assert.equal(await seed.save(record), true)
  const lines = [], calls = { early: 0 }
  let at = 1e9
  const rt = createDragonRuntime({ now: () => at, shared, root: w.ctx.root, getBlock: w.getBlock, log: line => lines.push(line), getFeet: w.feet,
    runtime: { ...w.ctx.runtime, raw, host, armor: () => ({ known: true, worn: [] }), inventory: () => w.inv },
    active: () => true, legacyBusy: () => false, legacyIdle: () => true, stopLegacy: () => {}, lifeKey: () => 'a/0', loading: () => false, threatened: () => false,
    stepPorts: signal => ({ ...w.ctx, shared, cancelled: () => signal.aborted, signal, log: line => lines.push(line) }),
    early: async () => { calls.early++; return { done: false, reason: '採掘を続けます。' } } })
  const run = async until => { for (const end = Date.now() + 10000; Date.now() < end;) { at += 2000; rt.tick(); await turns(50); await new Promise(resolve => setTimeout(resolve, 5)); if (until()) return true } return false }
  return { rt, run, lines, calls }
}

test('a collected vein foot one below the deepest floor stays in the mine at dusk', t => {
  const w = createMineWorld(t)
  const floor = { x: 9, y: w.plan.shaft.bottomY - 1, z: 7 }
  w.branch.shaft = { landings: { lower: true } }
  w.ctx.getFeet = () => ({ ...floor, x: 9.5, z: 7.5 })
  w.put(floor, 'air')
  assert.equal(insideMine(w.ctx, w.branch), false)
  w.branch.vein = { layer: 'lower', opened: [floor] }
  assert.equal(insideMine(w.ctx, w.branch), true)
  w.ctx.getFeet = () => ({ x: 9.5, y: floor.y + 5, z: 7.5 })
  assert.equal(insideMine(w.ctx, w.branch), false, 'the other levels of a matching column are outside the pocket')
  for (let i = 0; i < 5; i++) w.put({ ...floor, y: floor.y + i }, 'cobbled_deepslate')
  assert.equal(insideMine(w.ctx, w.branch), true, 'the supported return pillar reaches the opening')
  w.put({ ...floor, y: floor.y + 3 }, 'lava')
  assert.equal(insideMine(w.ctx, w.branch), false, 'the return column must be continuous')
})

test('night mining retreats along the received corridor when a creeper approaches the face', () => {
  const { retreatTarget } = require('../src/modes/mining/mine-night-work')
  const feet = { x: 41.5, y: -19.5, z: -23.5 }, ladder = { x: 20, z: -32 }
  const stands = new Map(Array.from({ length: 8 }, (_, i) => [`${41 - i},-24`, { ...feet, x: feet.x - i }]))
  const enemy = { entityType: 'minecraft:creeper', position: { x: 49, y: -20, z: -19.4 } }
  const target = () => retreatTarget(feet, ladder, stands, [enemy])
  assert.ok(target().x < feet.x - 4)
  stands.delete('40,-24')
  assert.equal(target(), null, 'no jump across a missing stand')
  assert.equal(retreatTarget(feet, ladder, stands, []), null)
})

test('a night return works the current commissioned level without changing the original delivery', async t => {
  const w = await inside(t)
  for (let i = 0; i < 24 && !w.branch.lobbyReady?.upper; i++) await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 8 })
  assert.ok(w.branch.lobbyReady?.upper)
  w.give('stone_sword')
  w.ctx.memory.stage = 'early'
  w.branch.request.delivered = true
  const requested = { ...w.branch.request }
  const digs = w.digs.length, climbs = w.climbs.length, cursor = w.branch.progress.upper.cursor
  w.ctx.shared.worldClocks = clock(15500)
  assert.equal((await leaveMine(w.ctx, w.branch)).code, 'MINE_NIGHT_HOLD')
  const { workAtNight } = require('../src/modes/mining/mine-night-work')
  const run = () => workAtNight(w.ctx)
  w.inv.uncertain = true
  assert.equal(await run(), null)
  w.inv.uncertain = false
  const out = await run()
  assert.equal(out?.result?.code, 'MINE_SEGMENT_ADVANCED', JSON.stringify({ out, feet: w.feet(), lines: w.lines.slice(-3) }))
  assert.match(out.reason, /夜.*採掘/)
  assert.ok(w.digs.length > digs)
  assert.equal(w.branch.progress.upper.cursor, cursor + 1)
  assert.deepEqual(w.branch.request, requested)
  assert.equal(w.climbs.length, climbs)
  assert.equal((await leaveMine(w.ctx, w.branch)).code, 'MINE_NIGHT_HOLD')
  w.ctx.shared.worldClocks = clock(24000 + 50)
  assert.equal(await run(), null)
  assert.equal(w.branch.progress.upper.cursor, cursor + 1)
})

test('stronghold rearm keeps mining after the pickaxe iron is ready and never climbs into darkness', async t => {
  const w = await inside(t)
  for (let i = 0; i < 24 && !w.branch.lobbyReady?.upper; i++) await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 3 })
  w.ctx.memory.stage = 'stronghold'
  w.ctx.memory.recovery = { rearm: true, lootChecked: true, gather: { name: 'iron_pickaxe', count: 1 } }
  Object.assign(w.branch.request, { layer: 'upper', requester: 'stronghold' })
  w.ctx.shared.worldClocks = clock(18800)
  w.give('stone_sword')
  w.give('raw_iron', 3)
  const requested = { ...w.branch.request }, climbs = w.climbs.length, cursor = w.branch.progress.upper.cursor
  assert.equal((await leaveMine(w.ctx, w.branch)).code, 'MINE_NIGHT_HOLD')
  const run = () => require('../src/modes/mining/mine-night-work').workAtNight(w.ctx)
  w.ctx.memory.stronghold = { departed: true }
  assert.equal(await run(), null)
  w.ctx.memory.stronghold.departed = false
  w.ctx.memory.nether = { finished: true, roundTrip: true }
  w.ctx.memory.recovery.at = 100
  const marker = w.ctx.memory.lootRecovery = { dimension: 'overworld', position: w.ctx.getFeet(), at: 100 }
  assert.equal(await run(), null)
  marker.position = { ...marker.position, x: marker.position.x + 1900 }
  assert.equal((await run())?.result?.code, 'MINE_SEGMENT_ADVANCED')
  assert.equal(w.ctx.memory.lootRecovery, marker)
  assert.equal(w.branch.progress.upper.cursor, cursor + 1)
  assert.equal(w.climbs.length, climbs)
  assert.deepEqual(w.branch.request, requested)
  // The same safe gallery can serve the regular outpost order after
  // recovery. Do not use an already delivered order to start more work.
  delete w.ctx.memory.lootRecovery
  delete w.ctx.memory.recovery
  w.ctx.shared.expeditionStarterOnly = true
  w.branch.request.targetHeld = 9
  w.branch.request.delivered = true
  assert.equal(await run(), null)
  w.branch.request.delivered = false
  assert.equal((await run())?.result?.code, 'MINE_SEGMENT_ADVANCED')
  assert.equal(w.climbs.length, climbs)
})

test('nether rearming can work a closed section on the iron level after loot recovery, without spending its delivery', async t => {
  const w = await inside(t)
  for (let i = 0; i < 24 && !w.branch.lobbyReady?.upper; i++) await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 8 })
  w.ctx.memory.stage = 'nether'
  w.ctx.memory.recovery = { rearm: true, lootChecked: true, gather: { name: 'iron_helmet', count: 1 } }
  Object.assign(w.branch.request, { layer: 'upper', requester: 'nether', delivered: true })
  w.ctx.shared.worldClocks = clock(15900)
  w.give('stone_sword')
  w.give('raw_iron', 8)
  const requested = { ...w.branch.request }, recover = structuredClone(w.ctx.memory.recovery)
  const before = w.digs.length, climbs = w.climbs.length, cursor = w.branch.progress.upper.cursor
  assert.equal((await leaveMine(w.ctx, w.branch)).code, 'MINE_NIGHT_HOLD')
  const run = () => require('../src/modes/mining/mine-night-work').workAtNight(w.ctx)
  w.ctx.memory.lootRecovery = { dimension: 'overworld' }
  assert.equal(await run(), null)
  delete w.ctx.memory.lootRecovery
  w.ctx.memory.recovery.lootChecked = false
  assert.equal(await run(), null)
  w.ctx.memory.recovery.lootChecked = true
  assert.equal(w.digs.length, before)
  // A pending drop in another dimension survives the whole refit. It
  // must neither be cleared nor stop safe work in the overworld mine.
  Object.assign(w.ctx.memory, {
    lastLife: { connectionId: 'new', deathId: 2 }, lastDeath: { dimension: 'nether' },
    nether: { roundTrip: true, homeGate: { x: 9, y: 60, z: 1 }, returning: 'supplies',
      departure: { connectionId: 'old', deathId: 1 } },
    lootRecovery: { dimension: 'nether', at: 100 }
  })
  w.ctx.memory.recovery.dimension = recover.dimension = 'nether'
  assert.equal((await run())?.result?.code, 'MINE_SEGMENT_ADVANCED')
  assert.deepEqual(w.ctx.memory.lootRecovery, { dimension: 'nether', at: 100 })
  delete w.ctx.memory.lootRecovery
  assert.ok(w.digs.length > before)
  assert.equal(w.branch.progress.upper.cursor, cursor + 1)
  assert.equal(w.climbs.length, climbs)
  assert.deepEqual(w.branch.request, requested)
  assert.deepEqual(w.ctx.memory.recovery, recover)
  assert.equal((await leaveMine(w.ctx, w.branch)).code, 'MINE_NIGHT_HOLD')
  // A refit can also outlive its death record when the reserve has
  // already been checked. The same live iron order still owns the floor.
  w.ctx.memory.recovery = null
  assert.equal((await run())?.result?.code, 'MINE_SEGMENT_ADVANCED')
  assert.equal(w.branch.progress.upper.cursor, cursor + 2)
  assert.deepEqual(w.branch.request, requested)
  assert.equal(w.climbs.length, climbs)
})

test('an optional overnight section never cuts a passage into an open cave while bringing iron home', async t => {
  const w = await inside(t)
  const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
  const { workAtNight } = require('../src/modes/mining/mine-night-work')
  for (let i = 0; i < 24 && !w.branch.lobbyReady?.upper; i++) await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 8 })
  w.ctx.memory.stage = 'early'
  w.ctx.shared.worldClocks = clock(16500)
  w.give('stone_sword')
  w.give('raw_iron', 7)
  assert.equal((await leaveMine(w.ctx, w.branch)).code, 'MINE_NIGHT_HOLD')
  const cursor = w.branch.progress.upper.cursor, digs = w.digs.length
  const cells = stepCells(w.plan, mineSteps(w.plan, { layer: 'upper' })[cursor])
  const wall = w.ctx.minePorts.lighting.boundary(w.plan, cells).find(p => p.y === 66)
  assert.ok(wall)
  w.put(wall, 'air')
  w.put({ ...wall, y: wall.y + 1 }, 'air')
  await workAtNight(w.ctx)
  assert.equal(w.digs.length, digs)
  assert.equal(w.branch.progress.upper.cursor, cursor)
  assert.equal(w.branch.segmentTask, undefined)
  assert.equal(w.branch.pendingAction, undefined)
})

test('a packed night shift stores spare stone on the current level then resumes cutting without going outside', async t => {
  const w = await inside(t)
  for (let i = 0; i < 24 && !w.branch.lobbyReady?.upper; i++) await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 8 })
  w.ctx.memory.stage = 'early'
  w.give('stone_sword')
  w.give('raw_iron', 3)
  const { occupied } = require('../src/modes/mining/mine-carry')
  w.give('cobbled_deepslate', (33 - occupied(w.inv)) * 64)
  const held = item => w.items.filter(i => i.name === 'minecraft:' + item).reduce((n, i) => n + i.count, 0)
  const before = held('cobbled_deepslate'), iron = held('raw_iron'), climbs = w.climbs.length
  const order = { ...w.branch.request }, cursor = w.branch.progress.upper.cursor
  assert.equal(occupied(w.inv), 33)
  w.ctx.shared.worldClocks = clock(16500)
  assert.equal((await leaveMine(w.ctx, w.branch)).code, 'MINE_NIGHT_HOLD')
  const run = () => require('../src/modes/mining/mine-night-work').workAtNight(w.ctx)
  const out = await run()
  assert.match(out?.reason ?? '', /収納.*空き\d+枠/)
  assert.ok(held('cobbled_deepslate') < before)
  assert.ok(w.branch.storage.lastDeposit.confirmedTransferred > 0)
  assert.equal(held('raw_iron'), iron)
  assert.deepEqual(w.branch.request, order)
  assert.equal(w.branch.progress.upper.cursor, cursor)
  assert.equal((await run())?.result.code, 'MINE_SEGMENT_ADVANCED')
  assert.equal(w.climbs.length, climbs)
})

test('the expedition keeps digging at night, but will not leave for missing supplies', async t => {
  const w = await inside(t)
  // Armed, as the Bot is at work: with the table the mine carries, an unarmed Bot would first make a sword.
  w.give('stone_sword')
  const house = { origin: { x: 40, y: 70, z: 40 }, done: true, built: true }
  const working = await expedition(t, w, { playerHouse: house, worldClocks: clock(15500) })
  assert.equal(await working.run(() => working.calls.early >= 2), true, 'the night in the mine is worked\n' + working.lines.join('\n'))
  const climbs = w.climbs.length, digs = w.digs.length
  const night = await expedition(t, w, { playerHouse: house, worldClocks: clock(15500), mineNightHold: { round: 0, dayTime: 15400 } })
  assert.equal(await night.run(() => night.lines.some(line => /夜間採掘でY/.test(line))), true, night.lines.join('\n'))
  assert.ok(w.digs.length > digs)
  assert.equal(w.climbs.length, climbs)
  assert.equal(night.calls.early, 0)
})

test('the expedition waits in a commissioned room when it has no safe pick', async t => {
  const w = await inside(t)
  w.give('stone_sword')
  const house = { origin: { x: 40, y: 70, z: 40 }, done: true, built: true }
  for (const item of w.items) if (/_pickaxe$/.test(item.name)) item.count = 0
  const before = w.feet()
  const waiting = await expedition(t, w, { playerHouse: house, worldClocks: clock(15500), mineNightHold: { round: 0, dayTime: 15400 } })
  await waiting.run(() => waiting.lines.some(line => /採掘場から地上へ出ずに中で朝を待ちます/.test(line)))
  assert.ok(waiting.lines.some(line => /採掘場から地上へ出ずに中で朝を待ちます/.test(line)), waiting.lines.join('\n'))
  assert.equal(waiting.calls.early, 0)
  assert.deepEqual(w.feet(), before)
})
