'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const model = require('../src/modes/house/waterguard-blueprint')
const starter = require('../src/modes/house/waterguard-starter-blueprint')
const lifecycle = require('../src/modes/house/waterguard-stages')
const { ensureWaterguardMaterial, supplyView, planWaterguardSupply } = require('../src/modes/house/waterguard-supply')
const { waterguardKeep } = require('../src/modes/house/waterguard-carry')
const { liveScope } = require('../src/modes/house/waterguard-journal')
const { RETAIN, capacityCargo } = require('../src/modes/mining/mine-carry')
const { starterWorld } = require('./helpers/waterguard-starter-world')
const { received } = require('./helpers/waterguard-world')

function fixture () {
  const w = starterWorld()
  for (const step of model.plan(w.origin).floor) for (const cell of step.expectedCells) w.set(cell.position, received(cell.nativeItem, model.propertiesFor(cell)))
  for (const x of [119, 120, 121]) w.set({ x, y: 63, z: 100 }, received('water', { liquid_depth: 0 }))
  const state = { origin: w.origin, starter: { ready: true, upgrade: { started: false }, owned: starter.plan(w.origin).temporarySteps.map(step => step.id) }, visit: {} }
  const phase = lifecycle.stages(state, w.getBlock), bundle = lifecycle.closureBundle(phase, w.getBlock), inventory = { known: true, items: [] }
  const give = (name, count) => {
    for (const row of inventory.items.filter(row => row.name === `minecraft:${name}` && row.count < 64)) {
      const add = Math.min(64 - row.count, count); row.count += add; count -= add
    }
    while (count > 0) { const n = Math.min(64, count); inventory.items.push({ slot: inventory.items.length, name: `minecraft:${name}`, count: n }); count -= n }
  }
  for (const { step, count } of bundle) {
    const name = step.item === 'wooden_trapdoor' ? 'trapdoor' : step.item === 'cobblestone_stairs' ? 'stone_stairs' : step.item
    give(name, count + (RETAIN[name] ?? 0) - (name === 'cobblestone_slab' ? 6 : 0))
  }
  give('stone_pickaxe', 1)
  Object.assign(inventory.items.find(row => row.name === 'minecraft:stone_pickaxe'), { durabilityKnown: true, durabilityRemaining: 130 })
  const crafts = []
  const raw = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'one', runtimeEntityId: '1', lifecycle: { deathId: 0 } }
  const ctx = { shared: {}, memory: { early: { waterguard: state } }, runtime: { inventory: () => inventory, raw: () => raw }, getBlock: w.getBlock,
    getFeet: () => ({ x: 111.5, y: 65, z: 109.5 }), cancelled: () => false, supplies: { station: async () => ({ x: 105, y: 65, z: 110 }) },
    house: { craft: async (output, times, position, options) => {
      assert.equal(output, 'minecraft:cobblestone_slab')
      assert.equal(times, 1)
      assert.ok(options.materialLimits()['minecraft:cobblestone'] >= 3)
      crafts.push({ output, times })
      let need = 3
      for (const row of inventory.items.filter(row => row.name === 'minecraft:cobblestone')) { const n = Math.min(need, row.count); row.count -= n; need -= n }
      assert.equal(need, 0)
      give('cobblestone_slab', 6)
      return true
    } } }
  state.starter.upgrade.waterProof = { version: 1, kind: 'refill', scope: liveScope(ctx), source: { x: 120, y: 63, z: 100 }, at: 0 }
  return { ctx, state, phase, bundle, inventory, give, crafts }
}

test('an earlier enclosure material is rechecked after a later slab craft consumes it, before any partition can be removed', async () => {
  const f = fixture(), cobble = f.bundle.find(row => row.step.item === 'cobblestone')
  assert.equal(supplyView(f.ctx).free('cobblestone'), cobble.count)
  const result = await lifecycle.prepareUpgrade(f.ctx, f.state, f.phase, { material: ensureWaterguardMaterial, force: true, stockPositions: [] })
  assert.equal(f.crafts.length, 1, 'the real supply planner crafted the missing slab batch')
  assert.equal(supplyView(f.ctx).free('cobblestone'), cobble.count - 3)
  assert.notEqual(result.code, 'WATERGUARD_UPGRADE_STARTED')
  assert.equal(f.state.starter.upgrade.started, false, 'a previous ready result cannot authorize opening the walls after its inputs changed')

  f.give('cobblestone', 3)
  const ready = await lifecycle.prepareUpgrade(f.ctx, f.state, f.phase, { material: ensureWaterguardMaterial, force: true, stockPositions: [] })
  assert.equal(ready.code, 'WATERGUARD_UPGRADE_STARTED')
  assert.equal(f.state.starter.upgrade.started, true)
  assert.ok(waterguardKeep(f.state).cobblestone >= cobble.count + RETAIN.cobblestone, 'the carried closure bundle stays protected from cargo storage')
  assert.equal(planWaterguardSupply(f.ctx, cobble.step, { minimum: cobble.count, amount: cobble.count, enclosureBundle: true }).ready, true,
    'the builder may spend its own reserved products while preserving the separate mine reserve')
})

test('closure stock holds only the exact build bundle and mining reserve, leaving surplus stone bankable', async () => {
  const f = fixture(), cobble = f.bundle.find(row => row.step.item === 'cobblestone')
  f.give('cobblestone_slab', 6)
  f.give('cobblestone', 512)
  const ready = await lifecycle.prepareUpgrade(f.ctx, f.state, f.phase, { material: ensureWaterguardMaterial, force: true, stockPositions: [] })
  assert.equal(ready.code, 'WATERGUARD_UPGRADE_STARTED')
  assert.equal(f.crafts.length, 0, 'all closure products are already received')
  const keep = waterguardKeep(f.state)
  assert.equal(keep.cobblestone, cobble.count + RETAIN.cobblestone)
  assert.equal(capacityCargo(f.inventory, keep).filter(row => row.name === 'minecraft:cobblestone').reduce((sum, row) => sum + row.count, 0), 512,
    'surplus can be deposited before another mining trip without consuming the closure bundle')
  assert.equal(planWaterguardSupply(f.ctx, cobble.step, { minimum: cobble.count, amount: cobble.count, enclosureBundle: true }).ready, true)
})

// Live 2026-11-30 16:01 and 2026-12-01 06:11 JST: the whole closing bundle was carried on the trip for water, and lost.
test('the water is settled before the other closing materials are gathered', async () => {
  const f = fixture()
  // No stone carried yet, and no water in sight: the bucket alone is in the bag.
  f.inventory.items = f.inventory.items.filter(row => !/cobblestone|stone_stairs|cobblestone_wall/.test(row.name))
  const getBlock = f.ctx.getBlock
  f.ctx.getBlock = (x, y, z) => y === 63 && z === 100 && [119, 120, 121].includes(x) ? received('air') : getBlock(x, y, z)
  const asked = []
  f.ctx.supplies.acquire = async (name, count) => { asked.push([name, count]); return { done: false } }
  const out = await lifecycle.prepareUpgrade(f.ctx, f.state, f.phase, { material: ensureWaterguardMaterial, force: true, stockPositions: [] })
  assert.equal(out.code, 'WATERGUARD_UPGRADE_WATER', JSON.stringify(out))
  assert.equal(f.state.starter.upgrade.surveying, true)
  assert.deepEqual(asked, [], 'no stone is asked for before the water is found')
  assert.equal(f.state.materialRequest, undefined)
})
