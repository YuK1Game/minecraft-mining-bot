'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { builderWorld } = require('./helpers/waterguard-builder-world')
const { runWaterguard, progressOf } = require('../src/modes/house/waterguard-runtime')
const model = require('../src/modes/house/waterguard-blueprint')
const starter = require('../src/modes/house/waterguard-starter-blueprint')
const { liveScope } = require('../src/modes/house/waterguard-journal')
const { MAX_VISIT_PLACEMENTS } = require('../src/modes/house/waterguard-schedule')

test('empty plot builds the entire iron-free starter through real executor, received navigation, chests and spawn before releasing the bucket request', async t => {
  const w = builderWorld(t), state = progressOf(w.ctx)
  state.materialRequest = { name: 'iron_ingot', target: 9, active: true }
  const selected = await runWaterguard(w.ctx, { findSite: async () => ({ ...w.origin }) })
  assert.equal(selected.code, 'WATERGUARD_SITE_SELECTED')
  let result
  for (let tick = 0; tick < 250 && !state.starter.ready; tick++) {
    result = await runWaterguard(w.ctx)
    assert.ok(['WATERGUARD_PROGRESS', 'WATERGUARD_VERIFY_STORAGE', 'WATERGUARD_STARTER_READY'].includes(result?.code), JSON.stringify({ tick, result, feet: w.feet(), failures: state.failures, lines: w.lines.slice(-3) }))
    assert.equal(w.asked.length, 0, 'all iron-independent products are already received; no ore, bucket or other supply trip precedes home')
  }
  assert.equal(result.code, 'WATERGUARD_STARTER_READY')
  assert.equal(starter.inspect(w.getBlock, state.origin).geometryComplete, true)
  assert.equal(w.places.length, w.dry.steps.length)
  assert.equal(state.starter.owned.length, w.dry.temporarySteps.length)
  assert.equal(state.verifiedPairs.length, 2)
  assert.equal(w.ctx.memory.early.spawnReady, true)
  assert.equal(w.writes.length, 2)
  assert.equal(w.ctx.shared.playerHouse.origin.constructionStage, 'starter')
  assert.equal(state.visit.exhausted, true, 'initial safety work releases the ordinary mining objective')
  assert.equal(w.places.filter(step => /iron|bucket/.test(step.name)).length, 0)
  assert.equal(state.materialRequest.name, 'iron_ingot')
  assert.equal((await runWaterguard(w.ctx)).code, 'WATERGUARD_MATERIAL')
  assert.deepEqual(w.asked, [['iron_ingot', 9]])
  assert.equal(w.ctx.waterguardGather, true, 'a confirmed home releases planned mining for later construction supply')
})

function adopted (w) {
  const state = progressOf(w.ctx)
  Object.assign(state, { origin: w.origin, operational: true, adopted: true,
    starter: { version: 1, hash: starter.HASH, ready: true, owned: w.dry.temporarySteps.map(step => step.id), upgrade: { started: false, completed: false } },
    verifiedPairs: w.dry.chestPairs.map(pair => ({ ...pair[0].position })), verificationScope: liveScope(w.ctx),
    visit: { startedAt: 1000, activeMs: 180000, placed: MAX_VISIT_PLACEMENTS, exhausted: true }, wasAway: false })
  w.ctx.shared.playerHouse = { origin: { ...w.origin }, operational: true, spawn: true, done: false }
  w.ctx.memory.early.spawnReady = true
  return state
}

test('the survival build lays the ready bed before spending the next day on the rest of the house', async t => {
  const w = builderWorld(t), state = progressOf(w.ctx)
  w.ctx.shared.expeditionStarterOnly = true
  await runWaterguard(w.ctx, { findSite: async () => ({ ...w.origin }) })
  const bed = w.dry.steps.find(s => s.item === 'bed')
  state.stage = 'B1'
  state.materialRequest = { name: 'cobblestone', target: 64, active: true }
  for (let i = 0; i < 6 && !model.standing(bed, w.getBlock); i++) await runWaterguard(w.ctx)
  assert.equal(w.asked.length, 0)
  assert.ok(model.standing(bed, w.getBlock))
  assert.ok(bed.dependencies.every(id => model.standing(w.dry.byId.get(id), w.getBlock)))
  assert.equal(state.starter.ready, false)
  assert.equal(state.adopted, false)
})

test('a builder short of roof slabs descends the real exterior stairs to craft at the indoor bench', async t => {
  const w = builderWorld(t, { built: true }), state = adopted(w)
  state.starter.ready = state.adopted = state.operational = false
  delete w.ctx.shared.playerHouse
  w.ctx.shared.expeditionStarterOnly = true
  w.setFeet({ x: w.origin.x + 1.5, y: w.origin.y + 4.5, z: w.origin.z + 10.5 })
  const door = w.dry.steps.find(s => s.component === 'starter.door')
  for (const p of door.cells) w.put(p, 'air')
  const at = await require('../src/modes/house/waterguard-home-access').starterStation(w.ctx, 'crafting_table')
  assert.deepEqual(at, w.dry.steps.find(s => s.item === 'crafting_table').position)
  assert.equal(Math.round(w.feet().y), w.origin.y + 1)
  assert.equal(w.places.length, 0)
})

test('a door waiting on crafting does not starve the support needed for the roof steps', async t => {
  const w = builderWorld(t, { built: true }), state = adopted(w)
  w.ctx.shared.expeditionStarterOnly = true
  state.starter.ready = state.adopted = state.operational = false
  delete w.ctx.shared.playerHouse
  const base = w.dry.byId.get('upper_slab-12-0-6')
  state.failures[base.id] = { tries: 1, code: 'WATERGUARD_PLACEMENT_UNREACHED' }
  for (const s of w.dry.steps) {
    if (s === base || s.component === 'starter.door' || s.component === 'starter.scaffold' && s.local.x === 12) {
      for (const p of s.cells) w.put(p, 'air')
    }
  }
  w.setFeet({ x: w.origin.x + 13.5, y: w.origin.y + 1, z: w.origin.z + 7.5 })
  const out = await runWaterguard(w.ctx, { ensureMaterial: async (ctx, step) => ({ ready: step.item === 'cobblestone' }) })
  assert.equal(out.code, 'WATERGUARD_PROGRESS', JSON.stringify(out))
  assert.ok(model.standing(base, w.getBlock))
})

test('the survival home releases mining after registration, keeps repair and never reports the large design complete', async t => {
  const w = builderWorld(t, { built: true }), state = adopted(w)
  const { shared, memory, runtime } = w.ctx
  shared.expeditionStarterOnly = true
  const stages = () => require('../src/modes/player-stages').playerStages(runtime.inventory(), null, shared.playerHouse, memory, shared).stages
  assert.equal(await runWaterguard(w.ctx), null)
  assert.equal(await runWaterguard(w.ctx, { capacityOnly: true }), null)
  assert.ok(!stages().some(s => s.id === 'base_upgrade'))
  assert.ok(stages().find(s => s.id === 'base').reached)
  assert.equal(state.done, false)
  const wall = w.dry.temporarySteps.find(s => s.component === 'starter.wall' && s.local.x === 12 && s.local.y === 1 && s.local.z === 10)
  w.put(wall.position, 'air')
  assert.equal((await runWaterguard(w.ctx)).code, 'WATERGUARD_PROGRESS')
  assert.equal(model.standing(wall, w.getBlock), true)
  assert.equal(await runWaterguard(w.ctx), null)
  assert.deepEqual(w.asked, [])
  shared.playerHouse.spawn = false
  assert.equal(stages().find(s => s.id === 'base').reached, false)
  state.starter.upgrade.started = true
  assert.ok(stages().some(s => s.id === 'base_upgrade'))
})

test('a spare torch restores the starter entrance during a supply visit without gathering logs again', async t => {
  const w = builderWorld(t, { built: true }), state = adopted(w)
  w.ctx.shared.expeditionStarterOnly = true
  const missing = w.dry.steps.find(s => s.item === 'torch' && s.local.x === 13)
  w.put(missing.position, 'air')
  w.items.splice(1)
  w.give('torch', 11)
  w.give('oak_log', 21)
  w.ctx.memory.early.mine = { branch: w.branch }
  w.branch.request = { layer: 'upper', resource: 'raw_iron', targetHeld: 16 }
  state.materialRequest = { name: 'log', target: 5, active: true }
  const request = structuredClone(w.branch.request)
  const torches = w.items.find(i => i.name === 'minecraft:torch')
  torches.count = 8
  assert.equal(await runWaterguard(w.ctx), null)
  assert.equal(state.materialRequest.name, 'log')
  torches.count = 11
  w.branch.segmentTask = { layer: 'upper' }
  assert.equal(await runWaterguard(w.ctx), null)
  assert.equal(state.materialRequest.name, 'log')
  delete w.branch.segmentTask
  const out = await runWaterguard(w.ctx)
  assert.equal(out?.code, 'WATERGUARD_PROGRESS', JSON.stringify(out))
  assert.ok(model.standing(missing, w.getBlock))
  assert.equal(w.items.find(i => i.name === 'minecraft:torch').count, 10)
  assert.equal(state.materialRequest, undefined)
  assert.deepEqual(w.branch.request, request)
  assert.deepEqual(w.asked, [])
})

test('starter damage repairs only the dry plan after the return budget and before a queued iron upgrade request', async t => {
  const w = builderWorld(t, { built: true }), state = adopted(w)
  const wall = w.dry.temporarySteps.find(step => step.component === 'starter.wall' && step.local.x === 12 && step.local.y === 1 && step.local.z === 10)
  w.put(wall.position, 'air')
  state.materialRequest = { name: 'iron_ingot', target: 9, active: true, upgrade: true }
  const result = await runWaterguard(w.ctx)
  assert.equal(result.code, 'WATERGUARD_PROGRESS', JSON.stringify(result))
  assert.equal(model.standing(wall, w.getBlock), true)
  assert.equal(w.places.length, 1)
  assert.equal(w.places[0].stepId, wall.id)
  assert.equal(w.asked.length, 0)
  assert.equal(state.starter.repairDeferredRequest.name, 'iron_ingot')
  delete state.starter.repairDeferredRequest
  assert.equal(await runWaterguard(w.ctx), null, 'an unfinished final 1160-step core cannot be mistaken for damage to the dry home')
})

test('an unknown dry core holds repair without placing, requesting iron or promoting final geometry', async t => {
  const w = builderWorld(t, { built: true }), state = adopted(w)
  const roof = w.dry.temporarySteps.find(step => step.component === 'roof.defensive'), get = w.ctx.getBlock
  w.ctx.getBlock = (x, y, z) => x === roof.position.x && y === roof.position.y && z === roof.position.z ? { known: false } : get(x, y, z)
  const result = await runWaterguard(w.ctx)
  assert.equal(result.phase, 'waiting')
  assert.equal(w.places.length, 0)
  assert.equal(w.asked.length, 0)
  assert.equal(state.origin.constructionStage, 'starter')
})

test('a restart inside first adoption completes the starter-ready checkpoint even after the initial visit budget', async t => {
  const w = builderWorld(t, { built: true }), state = adopted(w)
  state.starter.ready = false
  const out = await runWaterguard(w.ctx)
  assert.equal(out.code, 'WATERGUARD_STARTER_READY', JSON.stringify(out))
  assert.equal(state.starter.ready, true)
  assert.equal(state.adopted, true)
  assert.equal(w.places.length, 0)
  assert.equal(w.asked.length, 0)
})

test('a matching block arriving before the builder sends its action never fabricates temporary demolition ownership', async t => {
  const w = builderWorld(t, { built: true }), state = adopted(w)
  const wall = w.dry.temporarySteps.find(step => step.component === 'starter.wall' && step.local.y === 1)
  state.starter.owned = state.starter.owned.filter(id => id !== wall.id)
  w.put(wall.position, 'air')
  const out = await runWaterguard(w.ctx, { execute: async (ctx, step) => {
    assert.equal(step.id, wall.id)
    for (const cell of step.expectedCells) w.put(cell.position, cell.nativeItem.replace(/^minecraft:/, ''), model.propertiesFor(cell))
    return { status: 'completed', serverConfirmed: true, alreadyDone: true, stepId: step.id }
  } })
  assert.equal(out.code, 'WATERGUARD_PROGRESS')
  assert.equal(state.starter.owned.includes(wall.id), false)
  assert.notEqual(state.lastReceipt.placed, true)
})

test('compatible old full-base checkpoints migrate hash without inventing starter demolition ownership', async t => {
  const w = builderWorld(t), state = progressOf(w.ctx)
  Object.assign(state, { origin: { ...w.full.origin }, operational: true, adopted: true, hash: model.LEGACY_HASHES[0], done: true })
  w.ctx.shared.playerHouse = { origin: { ...w.full.origin }, operational: true, done: true, spawn: true }
  await runWaterguard(w.ctx, { capacityOnly: true })
  assert.equal(state.hash, model.HASH)
  assert.equal(state.starter, undefined)
  assert.equal(w.digs.length, 0)
})

// Live 2026-11-30 06:03-06:21 JST: after a restart every proved pair was forgotten and the Bot spent eighteen minutes
// getting back into the closed starter to open the chests again.
test('a new connection keeps the chest pairs that still stand and forgets only one with a half missing', async t => {
  const w = builderWorld(t, { built: true }), state = adopted(w)
  w.raw.connectionId = 'after-restart'
  const opened = w.opened.length
  await runWaterguard(w.ctx)
  assert.equal(state.verifiedPairs.length, 2, 'both pairs stand: none is opened again')
  assert.equal(w.opened.length, opened)
  w.raw.connectionId = 'another-restart'
  w.put(w.dry.chestPairs[1][1].position, 'air')
  await runWaterguard(w.ctx)
  assert.deepEqual(state.verifiedPairs.map(at => `${at.x},${at.y},${at.z}`), [w.dry.chestPairs[0][0].position].map(at => `${at.x},${at.y},${at.z}`), 'the pair with a half missing is forgotten')
})

// Live 2026-11-30 14:34-14:40 JST: a saved request for 「trapdoor」, which the gathering neither makes nor finds, was
// asked again on every look and across a restart.
test('a saved material request the gathering has no way to fill is dropped, not asked for ever', async t => {
  const w = builderWorld(t, { built: true }), state = adopted(w)
  state.materialRequest = { name: 'trapdoor', target: 1, active: true, upgrade: true }
  const asked = []
  w.ctx.supplies = { ...w.ctx.supplies, acquire: async (name, target) => { asked.push(name); return { done: false, reason: 'minecraft:trapdoor の回収を待っています。', missing: { name, count: target }, noSource: true } } }
  const out = await runWaterguard(w.ctx)
  assert.deepEqual(asked, ['trapdoor'], JSON.stringify(out))
  assert.equal(state.materialRequest, undefined)
  assert.equal(out.code, 'WATERGUARD_MATERIAL')
})

// Live 2026-12-01 01:46-03:05 JST: a request for 16 logs was resumed on every look for an hour while the count stood.
test('a material request that has brought nothing for ten minutes is given up; one that still grows is kept', async t => {
  const { supplyView } = require('../src/modes/house/waterguard-supply')
  const w = builderWorld(t, { built: true }), state = adopted(w)
  const now = (w.ctx.now ?? Date.now)(), held = supplyView(w.ctx).have('log')
  state.materialRequest = { name: 'log', target: held + 7, active: true, held, heldAt: now - 11 * 60000 }
  const stale = await runWaterguard(w.ctx)
  assert.equal(state.materialRequest, undefined, JSON.stringify(stale))
  assert.equal(w.asked.length, 0, 'not asked for again on this look')
  state.materialRequest = { name: 'log', target: held + 7, active: true, held: held - 1, heldAt: now - 11 * 60000 }
  await runWaterguard(w.ctx)
  assert.equal(state.materialRequest?.name, 'log', 'the count changed since: the request goes on')
  assert.deepEqual(w.asked.at(-1), ['log', held + 7])
})
