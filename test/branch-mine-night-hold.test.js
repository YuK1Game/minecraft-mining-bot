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

test('in the mine at night the expedition works on, and once a way out was refused it waits there for the morning', async t => {
  const w = await inside(t)
  // Armed, as the Bot is at work: with the table the mine carries, an unarmed Bot would first make a sword.
  w.give('stone_sword')
  const house = { origin: { x: 40, y: 70, z: 40 }, done: true, built: true }
  const working = await expedition(t, w, { playerHouse: house, worldClocks: clock(15500) })
  assert.equal(await working.run(() => working.calls.early >= 2), true, 'the night in the mine is worked\n' + working.lines.join('\n'))
  const before = w.feet()
  const waiting = await expedition(t, w, { playerHouse: house, worldClocks: clock(15500), mineNightHold: { round: 0, dayTime: 15400 } })
  await waiting.run(() => waiting.lines.some(line => /採掘場から地上へ出ずに中で朝を待ちます/.test(line)))
  assert.ok(waiting.lines.some(line => /採掘場から地上へ出ずに中で朝を待ちます/.test(line)), waiting.lines.join('\n'))
  assert.equal(waiting.calls.early, 0)
  assert.deepEqual(w.feet(), before)
})
