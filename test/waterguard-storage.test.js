'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { capacity, decideGrowth, storageBudget, expansionHold } = require('../src/modes/house/waterguard-storage')
const empty = () => ({ known: true, count: 0, name: null, fingerprint: null })
const chest = (occupied = 0) => Array.from({ length: 54 }, (_, slot) => slot < occupied
  ? { known: true, slot, count: 64, name: 'minecraft:cobblestone', fingerprint: 'cobble' } : { ...empty(), slot })
const cargo = (name, count, fingerprint = name) => ({ name: `minecraft:${name}`, count, fingerprint })

test('capacity uses real stack limits and exact metadata/NBT identity for merges', () => {
  const rows = chest(54)
  rows[0] = { known: true, count: 15, name: 'minecraft:ender_pearl', fingerprint: 'pearl' }
  assert.equal(capacity([rows], [cargo('ender_pearl', 1, 'pearl')]).fits, true)
  assert.equal(capacity([rows], [cargo('ender_pearl', 2, 'pearl')]).fits, false)
  assert.equal(capacity([rows], [cargo('ender_pearl', 1, 'renamed-pearl')]).fits, false)
  rows[0] = { known: true, count: 1, name: 'minecraft:iron_pickaxe', fingerprint: 'used-pickaxe' }
  assert.equal(capacity([rows], [cargo('iron_pickaxe', 1, 'used-pickaxe')]).fits, false)
  assert.equal(capacity([rows], [cargo('iron_pickaxe', 1, 'new-pickaxe')]).fits, false)
  rows[53] = empty()
  assert.equal(capacity([rows], [cargo('iron_pickaxe', 1, 'new-pickaxe')]).fits, true)
})

test('unknown or single container never establishes empty capacity or a full pair', () => {
  assert.equal(capacity([chest().slice(0, 27)], []).known, false)
  const rows = chest(); rows[5].known = false
  assert.equal(capacity([rows], []).known, false)
  const state = {}
  assert.deepEqual(decideGrowth(state, [rows], [cargo('diamond', 1)]), { target: 2, known: false, urgent: false })
  assert.equal(state.storage.active, false)
})

test('80 percent plus the next return requests the smallest milestone with 65 percent headroom', () => {
  const state = {}, boxes = [chest(44), chest(43)]
  let out = decideGrowth(state, boxes, [cargo('diamond', 64)])
  assert.equal(out.target, 5)
  assert.equal(state.storage.active, true)
  out = decideGrowth(state, [chest(), chest()], [])
  assert.equal(out.target, 5, 'less cargo cannot cancel the in-flight growth batch')
  assert.equal(state.storage.active, true, 'new pairs must first be verified')
  out = decideGrowth(state, [...boxes, chest(), chest(), chest()], [])
  assert.equal(state.storage.active, false)
  assert.equal(out.target, 5)
})

test('no ordinary growth below threshold; an incompatible full load is urgent and capped at 30', () => {
  const state = {}
  assert.equal(decideGrowth(state, [chest(40), chest(40)], []).target, 2)
  const full = [chest(54), chest(54)]
  const urgent = decideGrowth(state, full, [cargo('diamond', 64)])
  assert.equal(urgent.target, 5)
  assert.equal(urgent.urgent, true)
  const last = { storage: { target: 30, active: false } }
  const out = decideGrowth(last, Array.from({ length: 30 }, () => chest(54)), [cargo('diamond', 1)])
  assert.equal(out.target, 30)
  assert.equal(out.overloaded, true)
  assert.equal(expansionHold({ verifiedPairs: Array(30).fill({}) }), 'WATERGUARD_STORAGE_LIMIT')
})

test('finishing the building supplies all 30 pairs even when two boxes still have room', () => {
  const state = {}
  assert.equal(decideGrowth(state, [chest(), chest()], [], { verified: 2, finish: true }).target, 30)
  assert.equal(state.storage.active, true)
  assert.equal(decideGrowth(state, [], [], { verified: 30, finish: true }).target, 30)
  assert.equal(state.storage.active, false)
})

test('actual 54-slot receipts drive growth and a later same-visit receipt invalidates cached capacity', async () => {
  const { createReturnSim } = require('./helpers/player-return-sim')
  const { createWaterguardChestEvidence } = require('../src/modes/house/waterguard-chest-evidence')
  const { createContainerPorts } = require('../src/modes/return/container-ports')
  const model = require('../src/modes/house/waterguard-blueprint')
  const origin = { x: 0, y: 63, z: 0, blueprint: model.ID }, prepared = model.plan(origin), pairs = prepared.chestPairs.slice(0, 2)
  const sim = createReturnSim({ feet: { x: 13.5, y: 64, z: 9.5 }, items: [[0, 'iron_ingot', 64]] })
  const emptyRaw = structuredClone(sim.bag[35])
  sim.give(35, 'cobblestone', 64)
  const stone = structuredClone(sim.bag[35]); sim.bag[35] = emptyRaw; sim.resync()
  const evidence = createWaterguardChestEvidence({ getScope: () => sim.state.connectionId, getBlock: sim.getBlock })
  for (const pair of pairs) {
    for (const step of pair) {
      const at = step.position
      sim.placeChest(at.x, at.y, at.z)
      sim.setBlock(at.x, at.y, at.z, 'minecraft:chest', { properties: model.propertiesFor(step.expectedCells[0]) })
    }
    for (const [step, mate] of [[pair[0], pair[1]], [pair[1], pair[0]]]) evidence.applyPacket('block_entity_data', {
      position: step.position, nbt: { id: 'Chest', ...step.position, pairx: mate.position.x, pairz: mate.position.z }
    })
    sim.storeOf(pair[0].position).splice(0, 54, ...Array.from({ length: 54 }, (_, slot) => ({ ...structuredClone(stone), stack_id: 1000 + slot })))
  }
  const ctx = { shared: sim.shared, memory: { early: {} }, getInventory: sim.inventory, getBlock: sim.getBlock, getFeet: sim.getFeet,
    runtime: { raw: () => sim.state, inventory: sim.inventory, mainSlot: sim.mainSlot, armor: () => ({ known: true, worn: [] }) },
    hands: sim.mount().hands, house: { chestPair: evidence.pairAt }, operations: sim.operations, cancelled: () => false, now: sim.now, sleep: sim.sleep }
  const state = { origin, operational: true, verifiedPairs: pairs.map(pair => pair[0].position), visit: { startedAt: 1 } }
  const sight = { missing: [{ component: 'rooftop.deck' }] }, reach = async () => true
  assert.equal((await storageBudget(ctx, state, prepared, sight, { reach })).observing, true)
  assert.equal((await storageBudget(ctx, state, prepared, sight, { reach })).observing, true)
  const budget = await storageBudget(ctx, state, prepared, sight, { reach })
  assert.equal(budget.urgent, true)
  assert.equal(budget.target, 5)
  assert.equal(state.storage.observed.used, 108)
  // Finish the requested batch only for this cache regression: the next
  // receipt should be reread before another capacity decision is allowed.
  state.storage.target = 2; state.storage.active = false
  const at = pairs[0][0].position
  sim.storeOf(at).splice(0, 54, ...Array.from({ length: 54 }, () => structuredClone(emptyRaw)))
  const ports = createContainerPorts({ operations: sim.operations, getInventory: sim.inventory, getBlock: sim.getBlock, getFeet: sim.getFeet,
    memory: sim.shared.playerChestMemory, now: sim.now, sleep: sim.sleep })
  assert.equal((await ports.inspect(at)).status, 'completed')
  assert.equal((await storageBudget(ctx, state, prepared, sight, { reach })).observing, true, 'the old full-window cache must be invalidated')
  assert.equal((await storageBudget(ctx, state, prepared, sight, { reach })).urgent, false)
  assert.equal(state.storage.observed.used, 54)
  assert.equal(expansionHold(state, { getBlock: sim.getBlock, memory: sim.shared.playerChestMemory }), null, 'the real empty receipt wakes a held return')
  const first = pairs[0][0].position, second = pairs[0][1].position, cell = p => `${p.x},${p.y},${p.z}`
  sim.shared.playerChestMemory.seen.set(cell(second), chest(54))
  sim.shared.playerChestMemory.at.set(cell(second), sim.now() + 1)
  assert.equal(expansionHold(state, { getBlock: sim.getBlock, memory: sim.shared.playerChestMemory }), 'WATERGUARD_STORAGE_GROWTH', 'a stale empty first-half window cannot override the newer full partner')
  assert.equal(sim.shared.playerChestMemory.seen.get(cell(first)).filter(row => row.count === 0).length, 54)
})

test('storageBudget skips chest tour when all 30 blueprint pairs are already verified (capacityOnly)', async () => {
  const model = require('../src/modes/house/waterguard-blueprint')
  const origin = { x: 0, y: 63, z: 0, blueprint: model.ID }, prepared = model.plan(origin)
  const blocks = new Map()
  for (const pair of prepared.chestPairs) {
    for (const step of pair) {
      const at = step.position
      blocks.set(`${at.x},${at.y},${at.z}`, {
        known: true, name: 'minecraft:chest', boundingBox: 'block', extra: [],
        properties: model.propertiesFor(step.expectedCells[0])
      })
    }
  }
  let reached = 0
  const ctx = {
    shared: {}, memory: { early: {} },
    getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] },
    getFeet: () => ({ x: 7.5, y: 64, z: 4.5 }),
    getInventory: () => ({ known: true, items: [] }),
    runtime: { raw: () => ({ connectionId: 'c1', dimension: 'overworld', lifecycle: { deathId: 0 } }), inventory: () => ({ known: true, items: [] }), armor: () => ({ known: true, worn: [] }) },
    cancelled: () => false
  }
  const state = {
    origin, operational: true,
    verifiedPairs: prepared.chestPairs.map(pair => pair[0].position),
    storage: { target: 30, active: false, urgent: true }
  }
  const sight = { missing: [{ component: 'rooftop.deck' }] }
  const out = await storageBudget(ctx, state, prepared, sight, {
    reach: async () => { reached++; return true },
    finish: false, finalize: false
  })
  assert.deepEqual(out, { target: 30, urgent: false })
  assert.equal(reached, 0)
  assert.equal(state.storage.active, false)
  assert.equal(state.storage.urgent, false)
})

test('storageBudget falls back to the mate half when the first half is obstructed', async () => {
  const { createReturnSim } = require('./helpers/player-return-sim')
  const { createWaterguardChestEvidence } = require('../src/modes/house/waterguard-chest-evidence')
  const model = require('../src/modes/house/waterguard-blueprint')
  const origin = { x: 0, y: 63, z: 0, blueprint: model.ID }, prepared = model.plan(origin), pairs = prepared.chestPairs.slice(0, 2)
  const sim = createReturnSim({ feet: { x: 13.5, y: 64, z: 9.5 }, items: [[0, 'iron_ingot', 64]] })
  const emptyRaw = structuredClone(sim.bag[35])
  sim.give(35, 'cobblestone', 64)
  const stone = structuredClone(sim.bag[35]); sim.bag[35] = emptyRaw; sim.resync()
  const evidence = createWaterguardChestEvidence({ getScope: () => sim.state.connectionId, getBlock: sim.getBlock })
  for (const pair of pairs) {
    for (const step of pair) {
      const at = step.position
      sim.placeChest(at.x, at.y, at.z)
      sim.setBlock(at.x, at.y, at.z, 'minecraft:chest', { properties: model.propertiesFor(step.expectedCells[0]) })
    }
    for (const [step, mate] of [[pair[0], pair[1]], [pair[1], pair[0]]]) evidence.applyPacket('block_entity_data', {
      position: step.position, nbt: { id: 'Chest', ...step.position, pairx: mate.position.x, pairz: mate.position.z }
    })
    sim.storeOf(pair[0].position).splice(0, 54, ...Array.from({ length: 54 }, (_, slot) => ({ ...structuredClone(stone), stack_id: 2000 + slot })))
  }
  // Obstruct all open faces of pairs[0][0] (as dirt did in live 2026-12-04 17:37 JST) while leaving its mate open.
  const p0 = pairs[0][0].position, p1 = pairs[0][1].position
  // The outer side may already be the neighbouring pair's chest; never overwrite a blueprint chest.
  const outer = { x: p0.x + (p0.x - p1.x), y: p0.y, z: p0.z }
  if (!pairs.flat().some(step => step.position.x === outer.x && step.position.y === outer.y && step.position.z === outer.z)) sim.setBlock(outer.x, outer.y, outer.z, 'minecraft:cobblestone')
  sim.setBlock(p0.x, p0.y, p0.z - 1, 'minecraft:dirt')
  sim.setBlock(p0.x, p0.y, p0.z + 1, 'minecraft:dirt')
  sim.setBlock(p0.x, p0.y + 1, p0.z, 'minecraft:cobblestone')
  const ctx = {
    shared: sim.shared, memory: { early: {} }, getInventory: sim.inventory, getBlock: sim.getBlock, getFeet: sim.getFeet,
    runtime: { raw: () => sim.state, inventory: sim.inventory, mainSlot: sim.mainSlot, armor: () => ({ known: true, worn: [] }) },
    hands: sim.mount().hands, house: { chestPair: evidence.pairAt }, operations: sim.operations, cancelled: () => false, now: sim.now, sleep: sim.sleep
  }
  const state = { origin, operational: true, verifiedPairs: pairs.map(pair => pair[0].position), visit: { startedAt: 2 } }
  const sight = { missing: [{ component: 'rooftop.deck' }] }, reach = async () => true
  assert.equal((await storageBudget(ctx, state, prepared, sight, { reach })).observing, true)
  assert.equal((await storageBudget(ctx, state, prepared, sight, { reach })).observing, true)
  const budget = await storageBudget(ctx, state, prepared, sight, { reach })
  assert.equal(budget.observing, undefined)
  assert.equal(budget.urgent, true)
  assert.equal(budget.target, 5)
  assert.equal(state.storage.observed.used, 108)
})

test('storageBudget bounds retries on an unobservable chest pair instead of looping forever', async () => {
  const { createReturnSim } = require('./helpers/player-return-sim')
  const { createWaterguardChestEvidence } = require('../src/modes/house/waterguard-chest-evidence')
  const model = require('../src/modes/house/waterguard-blueprint')
  const origin = { x: 0, y: 63, z: 0, blueprint: model.ID }, prepared = model.plan(origin), pairs = prepared.chestPairs.slice(0, 2)
  const sim = createReturnSim({ feet: { x: 13.5, y: 64, z: 9.5 }, items: [[0, 'iron_ingot', 64]] })
  const evidence = createWaterguardChestEvidence({ getScope: () => sim.state.connectionId, getBlock: sim.getBlock })
  for (const pair of pairs) {
    for (const step of pair) {
      const at = step.position
      sim.placeChest(at.x, at.y, at.z)
      sim.setBlock(at.x, at.y, at.z, 'minecraft:chest', { properties: model.propertiesFor(step.expectedCells[0]) })
    }
    for (const [step, mate] of [[pair[0], pair[1]], [pair[1], pair[0]]]) evidence.applyPacket('block_entity_data', {
      position: step.position, nbt: { id: 'Chest', ...step.position, pairx: mate.position.x, pairz: mate.position.z }
    })
  }
  // Seal both halves of pairs[0] so neither half has an open stand.
  for (const step of pairs[0]) {
    const at = step.position
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
      const x = at.x + dx, y = at.y + dy, z = at.z + dz
      if (sim.getBlock(x, y, z)?.name !== 'minecraft:chest') sim.setBlock(x, y, z, 'minecraft:cobblestone')
    }
  }
  const logs = []
  const ctx = {
    shared: sim.shared, memory: { early: {} }, getInventory: sim.inventory, getBlock: sim.getBlock, getFeet: sim.getFeet,
    runtime: { raw: () => sim.state, inventory: sim.inventory, mainSlot: sim.mainSlot, armor: () => ({ known: true, worn: [] }) },
    hands: sim.mount().hands, house: { chestPair: evidence.pairAt }, operations: sim.operations, cancelled: () => false, now: sim.now, sleep: sim.sleep,
    log: text => logs.push(text)
  }
  const state = { origin, operational: true, verifiedPairs: pairs.map(pair => pair[0].position), visit: { startedAt: 3 } }
  const sight = { missing: [{ component: 'rooftop.deck' }] }, reach = async () => true
  // 3 bounded attempts on pairs[0], then 1 successful observation on pairs[1], then yields known: false without observing.
  for (let i = 0; i < 4; i++) assert.equal((await storageBudget(ctx, state, prepared, sight, { reach })).observing, true)
  const out = await storageBudget(ctx, state, prepared, sight, { reach })
  assert.equal(out.observing, undefined)
  assert.equal(out.known, false)
  assert.equal(out.urgent, false)
  assert.equal(out.target, 2)
  assert.equal(state.storage.active, false)
  assert.equal(logs.length, 1)
})
