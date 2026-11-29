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
