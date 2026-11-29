'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createReturnSim } = require('./helpers/player-return-sim')
const { migrateWaterguard } = require('../src/modes/house/waterguard-home')
const model = require('../src/modes/house/waterguard-blueprint')
const { createWaterguardChestEvidence } = require('../src/modes/house/waterguard-chest-evidence')
const copy = value => structuredClone(value)
const wear = raw => raw.extra?.nbt?.nbt?.value?.Damage?.value ?? 0

function fixture ({ carried = [[0, 'cobblestone', 64]], stored = [['iron_ingot', 9]] } = {}) {
  const sim = createReturnSim({ feet: { x: 0.5, y: 64, z: 1.5 }, items: carried })
  const source = sim.placeChest(0, 64, 0), origin = { x: 30, y: 63, z: 0, blueprint: model.ID, rotation: 0 }
  const pair = model.chestPairs(origin)[0], target = pair[0].position, mate = pair[1].position
  sim.placeChest(target.x, target.y, target.z)
  sim.placeChest(mate.x, mate.y, mate.z)
  const previous = copy(sim.bag[35])
  stored.forEach(([name, count, damage], slot) => { sim.give(35, name, count, damage); sim.storeOf(source)[slot] = copy(sim.bag[35]) })
  sim.bag[35] = previous; sim.resync()
  const evidence = createWaterguardChestEvidence({ getScope: () => sim.state.connectionId, getBlock: sim.getBlock })
  const receivePair = () => { for (const [at, other] of [[target, mate], [mate, target]]) evidence.applyPacket('block_entity_data', { position: at, nbt: { id: 'Chest', ...at, pairx: other.x, pairz: other.z } }) }
  receivePair()
  let state = { origin, previousBase: source }, durable = null, failAfterRequests = Infinity
  const ctx = { operations: sim.operations, getInventory: sim.inventory, getBlock: sim.getBlock, getFeet: sim.getFeet,
    runtime: { inventory: sim.inventory, mainSlot: sim.mainSlot, raw: () => sim.state }, shared: sim.shared, hands: sim.mount().hands, house: { chestPair: evidence.pairAt },
    cancelled: () => false, now: sim.now, sleep: sim.sleep,
    saveMine: async () => { if (sim.server.requests.length >= failAfterRequests) return false; durable = copy(state); return true } }
  // Walking is the boundary stub in this test. The container, item-stack
  // packets, peer, inventory reducer and durable transfer intent are real.
  const options = { reachOld: async () => { Object.assign(sim.body, { x: source.x + 0.5, y: source.y, z: source.z + 1.5 }); return true },
    reachNew: async () => { Object.assign(sim.body, { x: target.x + 0.5, y: target.y, z: target.z + 1.5 }); return true } }
  return { sim, ctx, source, target, mate, evidence, options, step: () => migrateWaterguard(ctx, state, options), get state () { return state },
    failSave: () => { failAfterRequests = sim.server.requests.length + 1 }, reload: () => { state = copy(durable); failAfterRequests = Infinity },
    reconnect: () => { sim.reconnect(); receivePair() } }
}

test('old chest-only base transfers through actual confirmed inventory/container packets and leaves its structure intact', async () => {
  const f = fixture()
  for (let n = 0; n < 8 && !f.state.migration?.done; n++) await f.step()
  assert.equal(f.state.migration.done, true)
  assert.equal(f.sim.stored(f.source, 'iron_ingot'), 0)
  assert.equal(f.sim.stored(f.target, 'iron_ingot'), 9)
  assert.equal(f.sim.held('cobblestone'), 64, 'carried mining supplies were not deposited with the migrated item')
  assert.equal(f.sim.getBlock(f.source.x, f.source.y, f.source.z).name, 'minecraft:chest')
  assert.equal(f.sim.server.requests.length, 2, 'one actual withdrawal and one actual deposit')
})

test('a reload after a server-confirmed deposit but before checkpoint commit reconciles both sides without sending again', async () => {
  const f = fixture()
  await f.step()
  assert.equal(f.state.migration.inTransit.stacks[0].count, 9)
  f.failSave()
  await f.step()
  assert.equal(f.sim.stored(f.target, 'iron_ingot'), 9)
  const sent = f.sim.server.requests.length
  f.reload()
  assert.equal(f.state.migration.pendingDeposit.count, 9)
  await f.step()
  assert.equal(f.state.migration.inTransit, null)
  assert.equal(f.state.migration.pendingDeposit, undefined)
  assert.equal(f.sim.server.requests.length, sent)
})

test('an unreceived old inventory does not complete migration or send a transfer', async () => {
  const f = fixture()
  f.sim.server.contents = 'omit'
  await f.step()
  assert.equal(f.state.migration.done, false)
  assert.equal(f.sim.server.requests.length, 0)
  assert.equal(f.sim.stored(f.source, 'iron_ingot'), 9)
})

test('migration follows the newly received worn tool and preserves a better carried tool with the same name', async () => {
  const f = fixture({ carried: [[0, 'cobblestone', 64], [1, 'diamond_pickaxe', 1, 5]], stored: [['diamond_pickaxe', 1, 1300]] })
  const kept = copy(f.sim.bag[1])
  await f.step()
  assert.equal(f.state.migration.inTransit.stacks[0].rows[0].slot, 2)
  assert.equal(f.state.migration.inTransit.stacks[0].rows[0].stackId, f.sim.bag[2].stack_id)
  // Equipment movement preserves the raw stack but changes its slot.
  ;[f.sim.bag[2], f.sim.bag[8]] = [f.sim.bag[8], f.sim.bag[2]]
  f.sim.resync()
  await f.step()
  assert.equal(f.state.migration.inTransit, null)
  assert.equal(f.sim.server.requests[1].from, 8)
  assert.equal(wear(f.sim.storeOf(f.target).find(raw => raw.count > 0)), 1300)
  assert.deepEqual(f.sim.bag[1], kept)
})

test('a merged withdrawal owns only the received increase, preserving the carried material baseline', async () => {
  const f = fixture({ carried: [[0, 'cobblestone', 40]], stored: [['cobblestone', 10]] })
  await f.step()
  assert.equal(f.state.migration.inTransit.stacks[0].baseline, 40)
  assert.equal(f.state.migration.inTransit.stacks[0].rows[0].baseCount, 40)
  assert.equal(f.sim.held('cobblestone'), 50)
  await f.step()
  assert.equal(f.sim.held('cobblestone'), 40)
  assert.equal(f.sim.stored(f.target, 'cobblestone'), 10)
  assert.equal(f.state.migration.inTransit, null)
})

test('a withdrawal whose checkpoint failed rebinds the actual received tool after reconnect without repeating the take', async () => {
  const f = fixture({ carried: [[0, 'diamond_pickaxe', 1, 5]], stored: [['diamond_pickaxe', 1, 1200]] })
  f.failSave()
  await f.step()
  assert.equal(f.sim.server.requests.length, 1)
  f.reload()
  assert.ok(f.state.migration.pending)
  f.reconnect()
  await f.step()
  await f.step()
  assert.equal(f.sim.server.requests.length, 2, 'one take and one deposit across the reconnect')
  assert.equal(f.state.migration.pending, undefined)
  assert.equal(f.state.migration.inTransit, null)
  assert.equal(wear(f.sim.bag[0]), 5)
  assert.equal(wear(f.sim.storeOf(f.target).find(raw => raw.count > 0)), 1200)
})

test('a same-name replacement cannot inherit the cargo entitlement or consume the carried tool', async () => {
  const f = fixture({ carried: [[0, 'diamond_pickaxe', 1, 5]], stored: [['diamond_pickaxe', 1, 1200]] })
  await f.step()
  const slot = f.state.migration.inTransit.stacks[0].rows[0].slot
  f.sim.give(slot, 'diamond_pickaxe', 1, 20)
  const out = await f.step()
  assert.equal(out.code, 'WATERGUARD_TRANSFER_INVENTORY')
  assert.equal(f.sim.server.requests.length, 1)
  assert.equal(f.sim.stored(f.target, 'diamond_pickaxe'), 0)
  assert.equal(wear(f.sim.bag[0]), 5)
})

test('the exact old chest slot is revalidated after reopen before any transfer is sent', async () => {
  const f = fixture({ carried: [[0, 'diamond_pickaxe', 1, 5]], stored: [['diamond_pickaxe', 1, 1200]] })
  let opens = 0
  f.sim.server.contents = at => {
    if (at.x === f.source.x && ++opens === 2) f.sim.storeOf(f.source)[0] = copy(f.sim.bag[0])
    return 'send'
  }
  await f.step()
  assert.equal(f.sim.server.requests.length, 0)
  assert.equal(f.state.migration.inTransit, null)
  assert.equal(f.state.migration.pending, undefined)
})

test('a partial deposit renews only the remaining received entitlement and never sends two transfers in one step', async () => {
  const f = fixture()
  f.sim.give(35, 'tuff', 64)
  for (let slot = 0; slot < 54; slot++) f.sim.storeOf(f.target)[slot] = copy(f.sim.bag[35])
  f.sim.give(35, 'iron_ingot', 60)
  f.sim.storeOf(f.target)[0] = copy(f.sim.bag[35])
  f.sim.bag[35] = copy(f.sim.bag[34]); f.sim.resync()
  await f.step()
  await f.step()
  assert.equal(f.sim.server.requests.length, 2)
  assert.equal(f.state.migration.inTransit.stacks[0].count, 5)
  assert.equal(f.state.migration.inTransit.stacks[0].rows[0].count, 5)
  assert.equal(f.sim.stored(f.target, 'iron_ingot'), 64)
  f.sim.storeOf(f.target)[1] = copy(f.sim.bag[34])
  await f.step()
  assert.equal(f.sim.server.requests.length, 3)
  assert.equal(f.state.migration.inTransit, null)
  assert.equal(f.sim.stored(f.target, 'iron_ingot'), 69)
})

test('unknown old item identity or an unconfirmed destination pair cannot be treated as empty or usable storage', async () => {
  const unknown = fixture()
  unknown.sim.storeOf(unknown.source)[0].network_id = 32700
  await unknown.step()
  assert.equal(unknown.state.migration.index, 0)
  assert.equal(unknown.state.migration.done, false)
  assert.equal(unknown.sim.server.requests.length, 0)
  const missingPair = fixture()
  await missingPair.step()
  missingPair.evidence.applyPacket('block_entity_data', { position: missingPair.target, nbt: { id: 'Chest', ...missingPair.target } })
  await missingPair.step()
  assert.equal(missingPair.sim.server.requests.length, 1)
  assert.equal(missingPair.state.migration.inTransit.stacks[0].count, 9)
  missingPair.sim.setBlock(missingPair.mate.x, missingPair.mate.y, missingPair.mate.z, 'minecraft:air')
  await missingPair.step()
  assert.equal(missingPair.sim.server.requests.length, 1, 'a received 27-slot window also stays unavailable')
})

test('one shipment collects different identities and repeated matching material before making a single delivery trip', async () => {
  const f = fixture({ carried: [[0, 'cobblestone', 40], [1, 'diamond_pickaxe', 1, 5]],
    stored: [['cobblestone', 10], ['diamond_pickaxe', 1, 1000], ['cobblestone', 8], ['iron_ingot', 9], ['cobblestone', 20]] })
  let deliveryTrips = 0, atNew = false
  const old = f.options.reachOld, next = f.options.reachNew
  f.options.reachOld = async () => { atNew = false; return old() }
  f.options.reachNew = async () => { if (!atNew) deliveryTrips++; atNew = true; return next() }
  for (let n = 0; n < 5; n++) {
    const before = f.sim.server.requests.length
    await f.step()
    assert.equal(f.sim.server.requests.length, before + 1, 'one real request per collection tick')
    assert.equal(deliveryTrips, 0, 'the old box is loaded before walking to the new one')
  }
  const batch = f.state.migration.inTransit
  assert.equal(batch.phase, 'deliver')
  assert.equal(batch.stacks.length, 3, 'identical NBT/material is merged into one cargo entitlement')
  const stone = batch.stacks.find(stack => stack.name === 'minecraft:cobblestone')
  assert.equal(stone.count, 38)
  assert.equal(stone.baseline, 40)
  assert.equal(stone.rows.length, 2, 'the second withdrawal exceeded the first main stack capacity')
  for (let n = 0; n < 8 && !f.state.migration.done; n++) {
    const before = f.sim.server.requests.length
    await f.step()
    assert.ok(f.sim.server.requests.length <= before + 1, 'at most one actual deposit per tick')
  }
  assert.equal(f.state.migration.done, true)
  assert.equal(deliveryTrips, 1)
  assert.equal(f.sim.held('cobblestone'), 40)
  assert.equal(wear(f.sim.bag[1]), 5)
  assert.equal(f.sim.stored(f.target, 'cobblestone'), 38)
  assert.equal(f.sim.stored(f.target, 'iron_ingot'), 9)
  assert.equal(wear(f.sim.storeOf(f.target).find(raw => raw.network_id === f.sim.bag[1].network_id)), 1000)
})

test('a full shipment leaves six main slots free and clears the old reserve claim before its first take', async () => {
  const carried = Array.from({ length: 29 }, (_, slot) => [slot, 'cobblestone', 64])
  const f = fixture({ carried, stored: [['iron_ingot', 64], ['diamond_pickaxe', 1, 1100]] })
  f.ctx.memory = { early: { reserveAt: f.source, reserveReady: true } }
  let reserveSaved = null
  const save = f.ctx.saveMine
  f.ctx.saveMine = async () => { reserveSaved = f.ctx.memory.early.reserveReady; return save() }
  f.sim.server.transfer = () => { assert.equal(reserveSaved, false, 'reserve invalidation was durable before sending the take'); return 'ok' }
  await f.step()
  assert.equal(f.state.migration.started, true)
  assert.equal(f.state.migration.inTransit.phase, 'deliver')
  assert.equal(f.sim.inventory().items.length, 30)
  assert.equal(f.sim.stored(f.source, 'diamond_pickaxe'), 1, 'the remaining stack waits for the next shipment')
  await f.step()
  assert.equal(f.state.migration.inTransit, null)
  await f.step()
  assert.equal(f.state.migration.inTransit.stacks[0].name, 'minecraft:diamond_pickaxe')
})

test('a repeated matching withdrawal reconciles after a failed checkpoint without counting prior cargo as the carried baseline', async () => {
  const f = fixture({ carried: [[0, 'cobblestone', 40]], stored: [['cobblestone', 10], ['cobblestone', 8]] })
  await f.step()
  assert.equal(f.state.migration.inTransit.stacks[0].count, 10)
  f.failSave()
  await f.step()
  assert.equal(f.sim.held('cobblestone'), 58)
  f.reload()
  assert.equal(f.state.migration.pending.count, 8)
  assert.equal(f.state.migration.inTransit.stacks[0].count, 10)
  f.reconnect()
  await f.step()
  const stone = f.state.migration.inTransit.stacks[0]
  assert.equal(stone.count, 18)
  assert.equal(stone.baseline, 40)
  assert.equal(stone.rows[0].baseCount, 40)
  await f.step()
  assert.equal(f.sim.held('cobblestone'), 40)
  assert.equal(f.sim.stored(f.target, 'cobblestone'), 18)
  assert.equal(f.sim.server.requests.length, 3, 'two takes and one deposit, without replay')
})

test('a miner already carrying 31 stacks still delivers one new stack instead of waiting below the normal pack-room threshold', async () => {
  const f = fixture({ carried: Array.from({ length: 31 }, (_, slot) => [slot, 'cobblestone', 64]) })
  await f.step()
  assert.equal(f.state.migration.inTransit.phase, 'deliver')
  assert.equal(f.sim.inventory().items.length, 32)
  await f.step()
  assert.equal(f.state.migration.inTransit, null)
  assert.equal(f.sim.stored(f.target, 'iron_ingot'), 9)
  assert.equal(f.sim.held('cobblestone'), 31 * 64)
})
