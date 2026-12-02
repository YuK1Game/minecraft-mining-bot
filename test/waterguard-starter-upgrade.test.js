'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { builderWorld } = require('./helpers/waterguard-builder-world')
const { runWaterguard, progressOf } = require('../src/modes/house/waterguard-runtime')
const starter = require('../src/modes/house/waterguard-starter-blueprint')
const model = require('../src/modes/house/waterguard-blueprint')
const lifecycle = require('../src/modes/house/waterguard-stages')
const { liveScope, journal } = require('../src/modes/house/waterguard-journal')
const { executeWaterguardStep, renewableWaterSource } = require('../src/modes/house/waterguard-place')
const { removalStep } = require('../src/modes/house/waterguard-remove')
const { supplyView, ensureWaterguardMaterial } = require('../src/modes/house/waterguard-supply')
const { coreSteps } = require('../src/modes/house/waterguard-schedule')
const { accessLayout } = require('../src/modes/house/waterguard-access')

function fixture (t) {
  const w = builderWorld(t, { built: true }), state = progressOf(w.ctx)
  Object.assign(state, { origin: { ...w.origin }, operational: true, adopted: true,
    starter: { version: 1, hash: starter.HASH, ready: true, owned: w.dry.temporarySteps.map(s => s.id), upgrade: { started: false, completed: false } },
    verifiedPairs: w.dry.chestPairs.map(pair => ({ ...pair[0].position })), verificationScope: liveScope(w.ctx),
    visit: { startedAt: 1000, activeMs: 180000, placed: 128, exhausted: true }, wasAway: false })
  w.ctx.shared.playerHouse = { origin: { ...w.origin }, operational: true, spawn: true, done: false }
  w.ctx.memory.early.spawnReady = true
  const apply = step => {
    for (const cell of step.expectedCells) {
      if (step.kind === 'place') w.put(cell.position, cell.nativeItem.replace(/^minecraft:/, ''), model.propertiesFor(cell))
      else {
        const block = w.getBlock(cell.position.x, cell.position.y, cell.position.z)
        if (step.kind === 'waterlog') block.extra = [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 } }]
        else block.properties.open_bit = Number(step.open)
      }
    }
  }
  const floor = () => { for (const step of w.full.floor) apply(step) }
  const materials = () => {
    const phase = lifecycle.stages(state, w.getBlock)
    for (const { step, count } of lifecycle.closureBundle(phase, w.getBlock)) {
      const name = step.kind === 'waterlog' ? 'bucket' : step.nativeItem.replace(/^minecraft:/, '')
      const view = supplyView(w.ctx), needed = Math.max(0, view.target(name, count) - view.have(name))
      if (needed) w.give(name, needed)
    }
  }
  const pond = (whole = true) => {
    const at = { x: w.origin.x + 20, y: w.origin.y, z: w.origin.z + 8 }
    for (const [dx, dz] of whole ? [[0, 0], [1, 0], [0, 1], [1, 1]] : [[0, 0]]) w.put({ x: at.x + dx, y: at.y, z: at.z + dz }, 'water', { liquid_depth: 0 })
    return at
  }
  w.onMine(at => {
    const door = w.dry.byId.get('starter-door-lower')
    const same = p => ['x', 'y', 'z'].every(axis => at[axis] === p?.[axis])
    if (same(door.position)) w.put(door.cells[1], 'air')
    for (const torch of w.dry.temporarySteps.filter(step => step.expectedCells[0].shape === 'wall_torch')) if (same(torch.support?.position)) w.put(torch.position, 'air')
  })
  return { ...w, state, apply, floor, materials, pond }
}

async function startUpgrade (w) {
  let out
  for (let tick = 0; tick < 6 && !w.state.starter.upgrade.started; tick++) {
    out = await runWaterguard(w.ctx, { capacityOnly: true })
    assert.ok(['WATERGUARD_UPGRADE_WATER_CHECK', 'WATERGUARD_WATER_RETURN', 'WATERGUARD_UPGRADE_STARTED'].includes(out?.code), JSON.stringify({ tick, out, feet: w.feet() }))
    assert.equal(w.digs.length, 0, 'the initial home remains closed throughout the real water-source trip')
  }
  assert.equal(out.code, 'WATERGUARD_UPGRADE_STARTED')
  assert.equal(w.state.starter.upgrade.waterProof.kind, 'refill')
  return out
}

test('the complete final floor, exact owned parts, all closure products and renewable water precede the first demolition', async t => {
  const w = fixture(t), state = w.state
  let phase = lifecycle.stages(state, w.getBlock)
  assert.equal(await lifecycle.prepareUpgrade(w.ctx, state, phase, { material: ensureWaterguardMaterial, force: true, stockPositions: [] }), null)
  assert.equal(state.starter.upgrade.started, false)
  w.floor(); w.materials()
  phase = lifecycle.stages(state, w.getBlock)
  const single = w.pond(false)
  assert.equal(renewableWaterSource(w.getBlock, single), false)
  let out = await lifecycle.prepareUpgrade(w.ctx, state, phase, { material: ensureWaterguardMaterial, force: true, stockPositions: [] })
  assert.equal(out.code, 'WATERGUARD_UPGRADE_WATER')
  assert.equal(state.starter.upgrade.started, false)
  w.pond(); delete state.starter.upgrade.surveying
  state.starter.owned.pop()
  out = await lifecycle.prepareUpgrade(w.ctx, state, phase, { material: ensureWaterguardMaterial, force: true, stockPositions: [] })
  assert.equal(out.code, 'WATERGUARD_REMOVAL_NOT_OWNED')
  assert.equal(w.digs.length, 0)
  state.starter.owned = w.dry.temporarySteps.map(step => step.id)
  out = await startUpgrade(w)
  assert.equal(out.code, 'WATERGUARD_UPGRADE_STARTED', JSON.stringify(out))
  assert.equal(w.digs.length, 0)
  assert.ok(w.intents.at(-1).starter.upgrade.started, 'start is durable before any demolition')
})

test('insufficient received pick durability prepares another stone pick before opening the enclosure', async t => {
  const w = fixture(t), state = w.state
  w.floor(); w.materials(); w.pond()
  w.items.find(row => row.name === 'minecraft:stone_pickaxe').durabilityRemaining = 0
  const out = await runWaterguard(w.ctx, { capacityOnly: true })
  assert.equal(out.code, 'WATERGUARD_UPGRADE_TOOL')
  assert.deepEqual(state.materialRequest, { name: 'stone_pickaxe', target: 2, active: true, upgrade: true })
  assert.equal(state.starter.upgrade.started, false)
  assert.equal(w.digs.length, 0)
})

test('a water source stays pinned through the proof trip, and a definitely unreachable candidate is replaced without opening home', async t => {
  const w = fixture(t), state = w.state
  w.floor(); w.materials(); w.pond()
  const phase = lifecycle.stages(state, w.getBlock)
  const prepare = () => lifecycle.prepareUpgrade(w.ctx, state, phase, { material: ensureWaterguardMaterial, force: true, stockPositions: [] })
  const first = await prepare(), source = { ...state.starter.upgrade.waterSource }
  assert.equal(first.probeStep.kind, 'refill')
  w.setFeet({ x: source.x + 2.5, y: source.y + 1, z: source.z + 2.5 })
  await prepare()
  assert.deepEqual(state.starter.upgrade.waterSource, source, 'moving closer to another pool cell cannot replace the source being proved')
  w.setFeet(accessLayout(w.origin).bottom)
  const out = await runWaterguard(w.ctx, { capacityOnly: true, execute: async () => ({ status: 'blocked', code: 'WATERGUARD_USE_UNREACHED', retrySafe: true }) })
  assert.equal(out.code, 'WATERGUARD_UPGRADE_WATER')
  assert.equal(state.starter.upgrade.started, false)
  assert.equal(state.starter.upgrade.waterSource, undefined)
  const next = await prepare()
  assert.equal(next.probeStep.kind, 'refill')
  assert.notDeepEqual(state.starter.upgrade.waterSource, source)
  assert.equal(lifecycle.rejectWaterSource(w.ctx, state, next.probeStep, { code: 'WATERGUARD_ACTION_UNCONFIRMED', retrySafe: false, ambiguous: true }), false)
  assert.equal(w.digs.length, 0)
})

test('an open upgrade cannot yield to a capacity-only remote guard and uses the received final entrance when returning', async t => {
  const w = fixture(t), state = w.state, journeys = []
  state.starter.upgrade.started = true
  for (const step of w.dry.earlyTemporarySteps) for (const at of step.cells) w.put(at, 'air')
  for (const step of coreSteps(w.full)) w.apply(step)
  w.ctx.shared.playerReturn = { state: 'held', hold: { code: 'WATERGUARD_STORAGE_GROWTH' } }
  w.setFeet({ x: w.origin.x + 100, y: w.origin.y + 1, z: w.origin.z + 100 })
  w.ctx.travelTo = async request => { journeys.push(request.destination) }
  const out = await runWaterguard(w.ctx, { capacityOnly: true })
  assert.equal(out.code, 'WATERGUARD_RETURN')
  const point = accessLayout(w.full.origin).approach
  assert.deepEqual(journeys, [{ x: point.x, z: point.z }])
  w.ctx.memory.early.mine = { branch: { segmentTask: {} } }
  assert.equal((await runWaterguard(w.ctx, { capacityOnly: true })).code, 'WATERGUARD_UPGRADE_OWNERSHIP_UNCONFIRMED')
})

test('missing carried closure material after opening never authorizes gathering or another mine request', async t => {
  const w = fixture(t), state = w.state, gathers = []
  w.floor()
  state.starter.upgrade.started = true
  state.starter.upgrade.removed = w.dry.earlyTemporarySteps.map(step => step.id)
  const out = await runWaterguard(w.ctx, { ensureMaterial: async (ctx, step, options) => { gathers.push(options.allowGather); return { ready: false } } })
  assert.equal(out.code, 'WATERGUARD_UPGRADE_MATERIAL_UNCONFIRMED')
  assert.ok(gathers.length > 0)
  assert.ok(gathers.every(value => value === false))
  assert.equal(state.materialRequest, undefined)
  assert.equal(w.asked.length, 0)
})

test('owned teardown preserves loaded equipment, keeps the construction stairs, survives restart, then forces closure past the mining budget', async t => {
  const w = fixture(t), state = w.state
  w.floor(); w.materials(); w.pond()
  await startUpgrade(w)
  const facilities = w.dry.placements.filter(s => ['storage', 'furniture', 'floor'].includes(s.component))
  const initial = facilities.map(s => s.expectedCells.map(c => structuredClone(w.getBlock(c.position.x, c.position.y, c.position.z))))
  const removable = w.dry.temporarySteps.filter(s => s.component !== 'starter.scaffold')
  for (let tick = 0; tick < removable.length; tick++) {
    const out = await runWaterguard(w.ctx)
    assert.equal(out.code, 'WATERGUARD_UPGRADE_REMOVAL', JSON.stringify({ tick, out, feet: w.feet(), last: w.lines.slice(-3) }))
    assert.ok(w.intents.at(-1).starter.upgrade.started)
  }
  assert.equal(state.starter.upgrade.removed.length, removable.length)
  assert.ok(w.dry.temporarySteps.filter(s => s.component === 'starter.scaffold').every(s => model.standing(s, w.getBlock)))
  assert.deepEqual(facilities.map(s => s.expectedCells.map(c => w.getBlock(c.position.x, c.position.y, c.position.z))), initial)
  // A hot reload restores the durable checkpoint; completed demolition IDs
  // must never be reused against final walls on those same coordinates.
  w.ctx.memory.early.waterguard = structuredClone(w.intents.at(-1))
  const resumed = w.ctx.memory.early.waterguard
  const attempted = []
  const out = await runWaterguard(w.ctx, { execute: async (ctx, step) => { attempted.push(step); return { status: 'blocked', retrySafe: true, code: 'FIXTURE_CLOSURE_RECEIPT_PENDING' } } })
  assert.equal(out.code, 'FIXTURE_CLOSURE_RECEIPT_PENDING')
  assert.equal(attempted.length, 1)
  assert.notEqual(attempted[0].kind, 'remove')
  assert.equal(resumed.visit.exhausted, true)
  assert.equal(w.asked.length, 0)

  // Receive the closed final core to exercise its final six removals and
  // adoption separately from the already covered final-shell placements.
  for (const step of coreSteps(w.full)) w.apply(step)
  // The corner walls' curbs (waterguard-site.js, user 2026-12-02 21:09 JST) are received too: this exercises the removals.
  for (const step of w.full.waterlogging) for (const spill of model.spillCells(step, w.getBlock, w.full)) w.put(spill.position, 'cobblestone')
  w.setFeet(accessLayout(w.full.origin).bottom)
  for (let tick = 0; tick < 12 && resumed.starter.upgrade.removed.length < w.dry.temporarySteps.length; tick++) {
    const removed = await runWaterguard(w.ctx)
    assert.ok(['WATERGUARD_UPGRADE_REMOVAL', 'WATERGUARD_PROGRESS'].includes(removed.code), JSON.stringify({ tick, removed, pending: resumed.pending, feet: w.feet() }))
  }
  assert.equal(resumed.starter.upgrade.removed.length, w.dry.temporarySteps.length)
  const promoted = await runWaterguard(w.ctx)
  assert.equal(promoted.code, 'WATERGUARD_UPGRADED', JSON.stringify(promoted))
  assert.equal(resumed.starter.upgrade.completed, true)
  assert.equal(resumed.origin.constructionStage, undefined)
  assert.equal(w.ctx.shared.playerHouse.origin.constructionStage, undefined)
  const transition = w.intents.find(s => s.starter?.upgrade?.promoting && !s.origin.constructionStage)
  assert.ok(transition, 'the final route is checkpointed before the adoption checkpoint')
  const afterCrash = structuredClone(transition)
  lifecycle.initialize(afterCrash, false)
  assert.equal(afterCrash.origin.constructionStage, undefined, 'restart inside the adoption window cannot restore a now-sealed wooden entrance')
})

test('unowned, changed or unknown temporary blocks cannot be mined, and an unanswered mine remains journalled until received air', async t => {
  const w = fixture(t), state = w.state
  w.floor(); state.starter.upgrade.started = true
  const phase = lifecycle.stages(state, w.getBlock), step = phase.removals[0], log = journal(w.ctx, state, phase.journalPlan)
  state.starter.owned = []
  assert.equal((await executeWaterguardStep(w.ctx, step, { beforeAction: log.beforeAction })).code, 'WATERGUARD_REMOVAL_NOT_OWNED')
  state.starter.owned = w.dry.temporarySteps.map(s => s.id)
  w.put(step.position, 'chest')
  assert.equal((await executeWaterguardStep(w.ctx, step, { beforeAction: log.beforeAction })).code, 'WATERGUARD_REMOVAL_CHANGED')
  const protectedStep = removalStep(w.dry.placements.find(s => s.item === 'furnace'))
  assert.equal((await executeWaterguardStep(w.ctx, protectedStep, { beforeAction: log.beforeAction })).code, 'WATERGUARD_REMOVAL_NOT_OWNED')
  w.apply(w.dry.byId.get(step.sourceId))
  w.ctx.house.mine = async () => false
  const out = await executeWaterguardStep(w.ctx, step, { beforeAction: log.beforeAction })
  assert.equal(out.code, 'WATERGUARD_REMOVAL_UNCONFIRMED', JSON.stringify(out))
  assert.equal(state.pending.action, 'remove')
  assert.equal(await log.reconcile(), false)
  assert.equal(w.digs.length, 0)
  for (const cell of step.cells) w.put(cell, 'air')
  assert.equal(await log.reconcile(), true)
  assert.equal(state.pending, undefined)
  assert.equal(lifecycle.rememberReceipt(state, phase, step.id, w.getBlock), true)
})

test('a compatible partial final wall is retained only with its floor water and preceding outer armour already received', t => {
  const w = fixture(t), state = w.state
  w.floor()
  const same = w.dry.temporarySteps.find(step => step.component === 'starter.wall' && w.full.placements.some(final => final.component === 'shell.inner' && JSON.stringify(final.position) === JSON.stringify(step.position)))
  assert.ok(same)
  state.starter.legacyHash = model.LEGACY_HASHES[0]
  state.starter.owned = state.starter.owned.filter(id => id !== same.id)
  for (const step of w.full.placements.filter(step => step.component === 'shell.outer')) w.apply(step)
  let phase = lifecycle.stages(state, w.getBlock)
  assert.ok(phase.removals.some(step => step.sourceId === same.id), 'covered dry legacy floor must not be silently treated as watered')
  const floor = w.full.floor.find(step => step.local.x === same.local.x && step.local.z === same.local.z)
  const water = w.full.byId.get(`water:${floor.id}`)
  assert.ok(water)
  w.apply(water)
  phase = lifecycle.stages(state, w.getBlock)
  assert.ok(state.starter.retained.includes(same.id))
  assert.equal(phase.removals.some(step => step.sourceId === same.id), false)
  assert.equal(state.starter.owned.includes(same.id), false, 'receiving a compatible old final wall never fabricates permission to demolish it')
  assert.equal(w.digs.length, 0)
})
