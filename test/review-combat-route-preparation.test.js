'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: turn } = require('node:timers/promises')
const { createWorld } = require('../src/host/world')
const { createMovement } = require('../src/movement/movement')
const { createCombatRoutePreparation } = require('../src/combat/route-preparation')
const { createActionOwnerTracker } = require('../src/common/action-owner-tracker')

function fixture () {
  const registry = require('prismarine-registry')('bedrock_1.26.60')
  const blocksByRuntimeId = Object.fromEntries(['air', 'stone'].map((name, id) => [id, { ...registry.blocksByName[name], stateId: registry.blocksByName[name].minStateId }]))
  const world = createWorld({ registry: { blocksByRuntimeId, blockStates: registry.blockStates, handleStartGame () {} } })
  world.applyPacket('start_game', { dimension: 'overworld' })
  const section = (x, y, z, id) => world.applyPacket('subchunk', { dimension: 0, cache_enabled: false, origin: { x, y, z }, entries: [{ dx: 0, dy: 0, dz: 0, result: 'success', payload: Buffer.from([9, 1, y & 255, 1, id * 2]) }] })
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) { section(x, 3, z, 1); section(x, 4, z, 0) }
  const state = { phase: 'spawned', profile: 'offline', realm: { id: 'fixture' }, connectionId: 'a', startedAt: '2026-11-20T00:00:00Z', runtimeEntityId: '1', lifecycle: { deathId: 0 }, dimension: 'overworld', health: 20, gameMode: 'survival', positionUpdatedAt: 'received', position: { x: 0.5, y: 65.62, z: 0.5 }, rotation: { yaw: -90, pitch: 0 } }
  const enemy = { runtimeId: '7', uniqueId: '-7', entityType: 'minecraft:zombie', dimension: 'overworld', alive: true, positionKnown: true, position: { x: 12.5, y: 64, z: 0.5 } }
  const packets = [], controller = new AbortController(), context = { signal: controller.signal }
  const movement = createMovement({ client: { queue: (name, packet) => { packets.push({ name, packet }); return { tick: packet.tick } } }, getState: () => structuredClone(state), world, version: '1.26.60', startGame: { current_tick: 1000n }, startGameReceivedAt: 0, clock: () => 1000 })
  movement.preview = () => assert.fail('Combat planning called the blocking preview')
  let current = movement, validLease = true, avoidance = []
  const factory = createCombatRoutePreparation({ requireLease: () => { if (!validLease) throw new Error('lease changed'); return state }, getMovement: () => current, getTarget: () => enemy,
    scopeOf: s => JSON.stringify([s.connectionId, s.dimension, s.lifecycle.deathId]), avoidance: () => avoidance, prepare () {} })
  const changeBlock = () => world.applyPacket('update_block', { position: { x: 1, y: 64, z: 0 }, block_runtime_id: 1, layer: 0 })
  return { state, enemy, context, controller, movement, packets, factory, world, changeBlock, changeOwner: () => { current = {} }, revokeLease: () => { validLease = false }, changeAvoidance: () => { avoidance = [{ id: 'other' }] } }
}

test('combat uses real cooperative native preparation and the tracked prepared-only activation sends no premature input', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const f = fixture(), options = { emergency: true, allowWater: false, maxDistance: 6, maxExpanded: 300 }, target = { x: 3.5, y: 64, z: 0.5 }
  let turns = 0, running = true
  const heartbeat = () => { if (running) { turns++; setImmediate(heartbeat) } }; setImmediate(heartbeat)
  try {
    const batch = f.factory(f.context, f.enemy)
    const route = await batch.preview(target, options)
    assert.equal(route.ready, true, route.reason); assert.ok(turns > 0); assert.equal(f.packets.length, 0)
    const owners = createActionOwnerTracker(), owner = owners.createOwner({ task: 'fixture' })
    owners.track(f.movement, ['start'], { isActive: () => false })
    batch.check()
    const started = owners.run(owner, () => f.movement.start(target, { ...options, requirePrepared: true }))
    assert.equal(started.phase, 'moving'); assert.equal(started.serverConfirmed, false)
    assert.ok(owners.serial(f.movement) > 0); assert.ok(f.packets.length > 0)
    assert.equal(owners.cancel(f.movement, owner, () => f.movement.stop()), true)
  } finally { running = false; f.movement.stop() }
})

test('a yielded combat route cannot use changed pose, target, actors, life, lease or cancellation', async () => {
  for (const change of [f => { f.state.position.x++ }, f => { f.enemy.position.x += 2 }, f => { f.enemy.uniqueId = '-8' }, f => { f.state.lifecycle.deathId++ }, f => f.changeAvoidance(), f => f.changeOwner(), f => f.revokeLease(), f => f.controller.abort(new Error('cancelled'))]) {
    const f = fixture(), batch = f.factory(f.context, f.enemy)
    const pending = batch.preview({ x: 3.5, y: 64, z: 0.5 }, { maxDistance: 6 })
    change(f)
    await assert.rejects(pending)
    assert.equal(f.packets.length, 0)
    f.movement.stop()
  }
})

test('terrain received during real native planning invalidates its observation before any input', async () => {
  const f = fixture(), batch = f.factory(f.context, f.enemy)
  let changed = false
  const observe = f.world.observeTerrain
  f.world.observeTerrain = () => {
    const witness = observe()
    return { ...witness, run (fn) {
      const result = witness.run(fn)
      // Deliver a real terrain packet immediately after the native generator
      // has read its first slice. This avoids relying on host timer speed or
      // changing terrain before the planner starts observing it.
      if (!changed && typeof result?.done === 'boolean') { changed = true; f.changeBlock() }
      return result
    } }
  }
  const pending = batch.preview({ x: 3.5, y: 64, z: 0.5 }, { maxDistance: 6 })
  await assert.rejects(pending, error => ['NAVIGATION_CONTEXT_CHANGED', 'NAVIGATION_TERRAIN_CHANGED'].includes(error.code))
  assert.equal(changed, true); assert.equal(f.packets.length, 0)
  f.movement.stop()
})

test('failed stance previews share one budget and a budget exhausted inside a native callback aborts the batch', async () => {
  let now = 0, calls = 0
  const state = { position: { x: 0, y: 65.62, z: 0 }, health: 20 }
  const movement = { preview: () => assert.fail('sync fallback'), previewAsync: async (point, options) => { calls++; now += 90; options.check(); return { ready: false } } }
  const factory = createCombatRoutePreparation({ requireLease: () => state, getMovement: () => movement, getTarget: () => null, scopeOf: () => 'life', avoidance: () => [], prepare () {}, now: () => now, yieldControl: () => turn() })
  const batch = factory({}, null, { maxMs: 250 })
  assert.equal((await batch.preview({ x: 1, y: 64, z: 0 })).ready, false)
  assert.equal((await batch.preview({ x: 2, y: 64, z: 0 })).ready, false)
  await assert.rejects(batch.preview({ x: 3, y: 64, z: 0 }), { code: 'COMBAT_ROUTE_BUDGET' })
  await assert.rejects(batch.preview({ x: 4, y: 64, z: 0 }), { code: 'COMBAT_ROUTE_BUDGET' })
  assert.equal(calls, 3)
})

// Live 2026-12-08 17:30:31-17:32:16 JST: a walking creeper moved within every retreat plan (19 ended 「Combat approach
// target changed during planning」) and the Bot died in the mine. A body that moved less than DRIFT_M keeps the plan.
test('a target or another body that moved a little keeps the plan; a block or more still starts it again', async () => {
  const { sameAvoidance, DRIFT_M } = require('../src/combat/route-preparation')
  const f = fixture(), batch = f.factory(f.context, f.enemy)
  const pending = batch.preview({ x: 3.5, y: 64, z: 0.5 }, { maxDistance: 6 })
  f.enemy.position.x -= 0.3
  const route = await pending
  assert.equal(route.ready, true, route.reason)
  f.movement.stop()
  const zombie = { id: '9', position: { x: 2, y: 64, z: 2 }, minDistance: 1.5, padding: 0 }
  assert.equal(sameAvoidance([zombie], [{ ...zombie, position: { x: 2.4, y: 64, z: 2 } }]), true)
  assert.equal(sameAvoidance([zombie], [{ ...zombie, position: { x: 2 + DRIFT_M + 0.1, y: 64, z: 2 } }]), false)
  assert.equal(sameAvoidance([zombie], [{ ...zombie, minDistance: 3 }]), false)
  assert.equal(sameAvoidance([zombie], []), false)
})

// Live 2026-12-09 16:29-16:36 JST: three skeletons' arrows hit the Bot while each approach was planned, and every hit
// (health down, knockback) ended the plan, 12 times 「Combat route origin, life or movement owner changed」.
test('a hit during planning keeps the plan; a step to another cell or a new life starts it again', async () => {
  const { ORIGIN_DRIFT_M } = require('../src/combat/route-preparation')
  const f = fixture(), batch = f.factory(f.context, f.enemy)
  const pending = batch.preview({ x: 3.5, y: 64, z: 0.5 }, { maxDistance: 6 })
  f.state.health -= 2
  f.state.position.z += ORIGIN_DRIFT_M - 0.1
  const route = await pending
  assert.equal(route.ready, true, route.reason)
  f.movement.stop()
})
