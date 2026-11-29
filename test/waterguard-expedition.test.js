'use strict'

// Real production expedition ownership, checkpoints, builder/site selection
// and active-mine classification. The early mining continuation is a boundary
// spy; block/inventory/position receipts come from the existing world fixtures.
// No builder, scheduler or executeWaterguardStep implementation is replaced.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createWorld, PICK } = require('./helpers/dragon-goal-world')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { received } = require('./helpers/waterguard-world')
const { createDragonRuntime } = require('../src/modes/dragon-runtime')
const { createDragonState } = require('../src/modes/dragon-state')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { insideMine } = require('../src/modes/mining/mine-location')
const model = require('../src/modes/house/waterguard-blueprint')

const SWORD = { slot: 1, name: 'minecraft:stone_sword', count: 1, durabilityRemaining: 100 }

async function surface (t, enabled) {
  const ground = received('stone'), air = received('air'), water = received('water', { liquid_depth: 0 })
  const getBlock = (x, y, z) => x === 20 && y === 63 && z === 0 ? water : y < 64 ? ground : air
  let w
  w = await createWorld(t, { items: [PICK, SWORD], getBlock,
    ports: () => ({ root: w.root, getBlock, getInventory: () => w.raw.inventory,
      hands: { walk: async () => { throw new Error('site selection does not move or place') } },
      house: {}, cells: () => new Map() }) })
  w.raw.position = { x: 0.5, y: 64, z: 0.5 }
  w.raw.runtimeEntityId = '41'
  w.boot({ waterguardAutoBuild: enabled })
  t.after(() => w.rt.cancel())
  return w
}

test('the production expedition owns an enabled new base and durably selects the semantic blueprint site', async t => {
  const w = await surface(t, true)
  assert.equal(w.rt.objective().id, 'base')
  assert.equal(w.rt.objective().legacy, false)
  assert.equal(w.rt.tick(), true, 'the old house job must not receive expedition ownership')
  await w.rt.settled()
  assert.notEqual(w.rt.runState().outcome?.code, 'STEP_THREW', w.rt.status()?.reason)
  assert.equal(w.calls, 0, 'the real builder runs before the ordinary early objective')
  const progress = w.rt.record().early.waterguard
  assert.equal(progress.blueprint, model.ID)
  assert.equal(progress.hash, model.HASH)
  assert.equal(progress.origin.blueprint, model.ID)
  assert.equal(progress.confirmedActions, 0, 'selecting a received site is not credited as construction')
  assert.deepEqual(w.shared.playerWaterguard.origin, progress.origin)
  const restored = createDragonState({ root: w.root, shared: {}, getState: () => w.raw,
    getLife: () => w.raw.lifecycle, getWorldId: () => 1 }).record()
  assert.deepEqual(restored.early.waterguard.origin, progress.origin, 'the production checkpoint survives a fresh state instance')
})

test('the same surface base objective uses the legacy owner only when automatic construction is disabled', async t => {
  const w = await surface(t, false)
  assert.equal(w.rt.objective().id, 'base')
  assert.equal(w.rt.objective().legacy, true)
  assert.equal(w.rt.tick(), false)
  await w.shared.flushDragonCheckpoints()
  assert.equal(w.rt.record().early.waterguard, undefined)
  assert.equal(w.calls, 0)
})

for (const stage of ['nether', 'stronghold']) test(`an ordinary overworld return in the saved ${stage} stage still starts automatic base migration`, async t => {
  const w = await surface(t, true)
  const checkpoint = createDragonState({ root: w.root, shared: w.shared, getState: () => w.raw,
    getLife: () => w.raw.lifecycle, getWorldId: () => 1 })
  const record = checkpoint.record()
  record.stage = stage
  assert.equal(await checkpoint.save(record), true)
  assert.equal(w.rt.tick(), true)
  await w.rt.settled()
  assert.notEqual(w.rt.runState().outcome?.code, 'STEP_THREW', w.rt.status()?.reason)
  const after = w.rt.record()
  assert.equal(after.stage, stage, 'site selection does not complete the expedition')
  assert.equal(after.early.waterguard.blueprint, model.ID)
  assert.equal(after.early.waterguard.origin.blueprint, model.ID)
  assert.equal(after.early.waterguard.confirmedActions, 0)
  assert.equal(w.calls, 0)
})

test('the production builder yields inside the real planned mine without moving home or changing the mining cursor', async t => {
  const w = createMineWorld(t)
  for (let n = 0; n < 200 && !((w.branch.progress.upper.cursor ?? 0) >= 3 && insideMine(w.ctx, w.branch)); n++) {
    await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 8 })
  }
  assert.equal(insideMine(w.ctx, w.branch), true, 'the real mining controller has entered its saved mine')
  w.give('stone_sword', 1)
  const raw = () => ({ ...w.raw, position: w.feet() })
  const host = () => ({ getLife: () => w.raw.lifecycle, meta: { startGame: { seed: 1 } }, world: { getBlock: w.getBlock } })
  const seed = createDragonState({ root: w.ctx.root, shared: {}, getState: raw, getLife: () => w.raw.lifecycle, getWorldId: () => 1 })
  const record = seed.record()
  Object.assign(record.early, { spawnReady: true, mine: { branch: w.branch } })
  assert.equal(await seed.save(record), true)
  const shared = { waterguardAutoBuild: true, playerHouse: { done: true, built: true, origin: { x: 40, y: 70, z: 40 } } }
  const before = { feet: w.feet(), branch: JSON.parse(JSON.stringify(w.branch)), walks: w.walks.length, climbs: w.climbs.length, placements: w.places.length }
  let continuations = 0
  const rt = createDragonRuntime({ now: () => 1e9, shared, root: w.ctx.root, getBlock: w.getBlock, getFeet: w.feet,
    runtime: { ...w.ctx.runtime, raw, host, armor: () => ({ known: true, worn: [] }), inventory: () => w.inv },
    active: () => true, legacyBusy: () => false, legacyIdle: () => true, stopLegacy: () => {},
    lifeKey: () => 'a/0', loading: () => false, threatened: () => false,
    stepPorts: signal => ({ ...w.ctx, shared, signal, cancelled: () => signal.aborted,
      getInventory: () => w.inv, house: { place: () => { throw new Error('construction cannot preempt mine work') } } }),
    early: async ctx => {
      continuations++
      assert.equal(insideMine(ctx, ctx.memory.early.mine.branch), true)
      return { done: false, reason: '採掘の作業を続けます。' }
    } })
  t.after(() => rt.cancel())
  assert.equal(rt.tick(), true)
  await rt.settled()
  assert.notEqual(rt.runState().outcome?.code, 'STEP_THREW', rt.status()?.reason)
  assert.equal(continuations, 1)
  const after = rt.record()
  assert.equal(after.early.waterguard.blueprint, model.ID, 'the actual builder inspected the active context')
  assert.equal(after.early.waterguard.wasAway, true)
  assert.equal(after.early.waterguard.origin, null, 'no site is selected from underground')
  assert.deepEqual(after.early.mine.branch, before.branch)
  assert.deepEqual(w.feet(), before.feet)
  assert.equal(w.walks.length, before.walks)
  assert.equal(w.climbs.length, before.climbs)
  assert.equal(w.places.length, before.placements)
})
