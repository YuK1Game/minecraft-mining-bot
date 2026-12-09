'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { waterguardKeep, rememberMaterial, rememberRequest } = require('../src/modes/house/waterguard-carry')
const { planWaterguardSupply, ensureWaterguardMaterial, supplyView } = require('../src/modes/house/waterguard-supply')
const { constructionKeep, capacityCargo } = require('../src/modes/mining/mine-carry')
const { packRoom } = require('../src/modes/dragon-pack-room')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { createDragonRuntime } = require('../src/modes/dragon-runtime')
const { createDragonState } = require('../src/modes/dragon-state')

test('one received construction batch survives mine storage while remaining available to its own crafter', t => {
  const w = createMineWorld(t), state = w.ctx.memory.early.waterguard = {}
  w.give('cobblestone', 64)
  const step = { id: 'next-wall', kind: 'place', item: 'cobblestone' }
  const supply = planWaterguardSupply(w.ctx, step, { amount: 64 })
  assert.equal(supply.ready, true)
  assert.equal(supply.hold.cobblestone, 128)
  assert.equal(rememberMaterial(w.ctx, state, step, supply), true)
  const keep = constructionKeep(w.ctx, w.branch, 'upper')
  assert.equal(keep.cobblestone, 128)
  assert.equal(capacityCargo(w.inv, keep).some(row => row.name === 'minecraft:cobblestone'), false)
  assert.equal(supplyView(w.ctx).free('cobblestone'), 64, 'the builder may consume its own reserved batch')
  w.give('cobblestone', 20)
  assert.equal(capacityCargo(w.inv, keep).filter(row => row.name === 'minecraft:cobblestone').reduce((n, row) => n + row.count, 0), 20)
  state.migration = { inTransit: { name: 'minecraft:cobblestone', count: 20 } }
  assert.equal(constructionKeep(w.ctx, w.branch, 'upper').cobblestone, 148)
  assert.equal(supplyView(w.ctx).free('cobblestone'), 64, 'the separate migration cargo cannot pay for building')
})

test('a partially prepared recipe retains its received ingredients and releases the previous batch', t => {
  const w = createMineWorld(t), state = w.ctx.memory.early.waterguard = { carry: { stepId: 'old', keep: { stone: 32 } } }
  w.give('iron_ingot', 5)
  const step = { id: 'door', kind: 'place', item: 'iron_door' }
  const supply = planWaterguardSupply(w.ctx, step, { amount: 2 })
  assert.equal(supply.ready, false)
  assert.equal(supply.hold.iron_ingot, 5)
  rememberMaterial(w.ctx, state, step, supply)
  assert.deepEqual(state.carry, { stepId: 'door', keep: { iron_ingot: 5 } })
  w.ctx.shared.inventoryUncertain = true
  assert.equal(rememberMaterial(w.ctx, state, { id: 'other' }, { hold: {} }), false)
  assert.equal(state.carry.stepId, 'door')
  assert.deepEqual(waterguardKeep({ done: true, carry: state.carry }), {})
})

test('migration batches protect counts and baselines for every distinct item descriptor', () => {
  const state = { carry: { keep: { cobblestone: 64 } }, migration: { inTransit: { version: 2, phase: 'deliver', stacks: [
    { name: 'minecraft:cobblestone', fingerprint: 'stone', count: 40, baseline: 100 },
    { name: 'minecraft:iron_pickaxe', fingerprint: 'enchanted', count: 1, baseline: 1 },
    { name: 'minecraft:iron_pickaxe', fingerprint: 'plain', count: 1, baseline: 2 }
  ] } } }
  assert.deepEqual(waterguardKeep(state), { cobblestone: 140, iron_pickaxe: 5 })
  state.migration.pending = { name: 'minecraft:oak_planks', count: 64, before: [{ name: 'minecraft:oak_planks', count: 32 }] }
  assert.equal(waterguardKeep(state).oak_planks, 96, 'unresolved incoming transfer cannot be silently banked before reconciliation')
})

test('a completed material request hands its ingredient reservation to the active batch', t => {
  const w = createMineWorld(t), state = { materialRequest: { name: 'log', target: 24 }, carry: { stepId: 'chest', keep: {} } }
  w.give('oak_log', 24)
  assert.equal(rememberRequest(w.ctx, state, state.materialRequest), true)
  delete state.materialRequest
  assert.equal(waterguardKeep(state).log, 24)
  assert.equal(capacityCargo(w.inv, waterguardKeep(state)).some(row => row.name === 'minecraft:oak_log'), false)
})

test('pack relief drops received junk stacks without discarding the prepared batch or migration cargo', async () => {
  const items = [...Array(4).fill(['cobblestone', 64]), ['stone', 8], ['granite', 64], ...Array(30).fill(['diamond', 1])]
    .map(([name, count], slot) => ({ slot, name: `minecraft:${name}`, count }))
  let inventory = { known: true, items }, feet = { x: 0.5, y: 64, z: 0.5 }
  const dropped = [], state = { carry: { keep: { cobblestone: 128 } }, migration: { inTransit: { name: 'stone', count: 4 } } }
  const out = await packRoom({ shared: {}, getInventory: () => inventory, getFeet: () => feet,
    keep: () => waterguardKeep(state), cells: () => new Map([['a', { x: 4, y: 64, z: 0 }]]),
    walk: async to => { feet = to; return true }, drop: async (slot, count) => {
      const row = inventory.items.find(row => row.slot === slot)
      assert.equal(row.count, count, 'whole actual stacks, never a fabricated reduced count')
      dropped.push(row.name)
      inventory = { ...inventory, items: inventory.items.filter(row => row.slot !== slot) }
      return { phase: 'completed' }
    } })
  assert.equal(out.phase, 'waiting')
  assert.deepEqual(dropped, ['minecraft:granite'])
  assert.equal(inventory.items.find(row => row.name === 'minecraft:stone').count, 8)
})

test('delivered mine requests are durable and consuming their output does not block a different building ingredient', async t => {
  const w = createMineWorld(t)
  w.give('raw_iron', 3)
  const original = w.ctx.saveMine
  w.ctx.saveMine = async () => w.branch.request?.delivered === true ? false : original()
  let out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 3 })
  assert.equal(out.done, false)
  assert.equal(out.result.code, 'MINE_CHECKPOINT')
  assert.equal(w.branch.request.delivered, undefined)
  w.ctx.saveMine = original
  out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 3 })
  assert.equal(out.done, true)
  assert.equal(w.branch.request.delivered, true)
  assert.equal(w.saved.at(-1).branch.request.delivered, true)
  for (const row of w.items) if (row.name === 'minecraft:raw_iron') row.count = 0
  const before = JSON.stringify(w.branch.progress), calls = []
  w.ctx.supplies.acquire = async (name, target) => { calls.push([name, target]); return { done: false } }
  out = await ensureWaterguardMaterial(w.ctx, { id: 'wall', kind: 'place', item: 'cobblestone' }, { allowGather: true })
  assert.equal(out.deferred, undefined)
  assert.deepEqual(calls, [['cobblestone', 128]])
  assert.equal(JSON.stringify(w.branch.progress), before)
  w.give('coal', 1)
  w.ctx.saveMine = async () => w.branch.request?.delivered === true ? false : original()
  await requestMine(w.ctx, { resource: 'coal', targetHeld: 1 })
  assert.equal(w.branch.request.resource, 'coal')
  assert.equal(w.branch.request.delivered, undefined, 'a new request starts without the earlier delivery flag')
})

test('the expedition exposes construction holds after an earlier mine request has been delivered and spent', async t => {
  const w = createMineWorld(t), raw = () => ({ ...w.raw, position: w.feet() })
  const seed = createDragonState({ root: w.ctx.root, shared: {}, getState: raw, getLife: () => w.raw.lifecycle, getWorldId: () => 1 })
  const record = seed.record()
  w.branch.request = { resource: 'raw_iron', targetHeld: 20, delivered: true, layer: 'upper' }
  Object.assign(record.early, { mine: { branch: w.branch }, waterguard: { carry: { keep: { cobblestone: 128 } } } })
  assert.equal(await seed.save(record), true)
  const rt = createDragonRuntime({ root: w.ctx.root, shared: {}, getBlock: w.getBlock, active: () => true,
    runtime: { ...w.ctx.runtime, raw, host: () => ({ getLife: () => w.raw.lifecycle, meta: { startGame: { seed: 1 } } }) } })
  assert.deepEqual(rt.mineKeep(w.inv), { cobblestone: 128 })
  assert.equal(rt.mineKeep({ known: false }), null)
})

// Live 2026-12-02 01:38-04:56 JST: 44 pieces of raw meat banked in the mine's chest, nothing to eat above.
test('raw meat is kept with the food when the bag is relieved, and only what is over the food\'s count is banked', () => {
  const row = (slot, name, count) => ({ slot, name: `minecraft:${name}`, count })
  const few = { known: true, items: [row(0, 'beef', 7), row(1, 'chicken', 11), row(2, 'cooked_mutton', 2), row(3, 'rotten_flesh', 5)] }
  assert.deepEqual(capacityCargo(few, {}).map(item => item.name), ['minecraft:rotten_flesh'], 'the meat stays, the extra goes')
  const many = { known: true, items: [row(0, 'mutton', 30), row(1, 'porkchop', 9)] }
  assert.deepEqual(capacityCargo(many, {}).map(item => [item.name, item.count]), [['minecraft:porkchop', 7]], 'over 32 the rest is banked')
})

test('the ore a later stage asked the mine for is kept as well (raw gold for the nether boots)', async t => {
  const w = createMineWorld(t), raw = () => ({ ...w.raw, position: w.feet() })
  const seed = createDragonState({ root: w.ctx.root, shared: {}, getState: raw, getLife: () => w.raw.lifecycle, getWorldId: () => 1 })
  const record = seed.record()
  record.stage = 'nether'
  w.branch.request = { resource: 'raw_gold', targetHeld: 4, requester: 'nether', layer: 'upper' }
  Object.assign(record.early, { mine: { branch: w.branch } })
  assert.equal(await seed.save(record), true)
  const rt = createDragonRuntime({ root: w.ctx.root, shared: {}, getBlock: w.getBlock, active: () => true,
    runtime: { ...w.ctx.runtime, raw, host: () => ({ getLife: () => w.raw.lifecycle, meta: { startGame: { seed: 1 } } }) } })
  assert.equal(rt.mineKeep(w.inv)?.raw_gold, 4, 'the stage is not asked: a deposit must not bank the gold the boots wait on')
})
