'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: turn } = require('node:timers/promises')
const { createSerializer, createDeserializer } = require('bedrock-protocol/src/transforms/serializer')
const { createPhysics } = require('../src/movement/physics')
const { createMovement } = require('../src/movement/movement')
const { buildStationaryInput } = require('../src/movement/input')
const { createMeleeCombat, descendingCriticalFrame } = require('../src/combat/melee-combat')

const air = () => ({ network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: { has_nbt: 'false', can_place_on: [], can_destroy: [] } })
const rawItem = (networkId, stackId) => ({ ...air(), network_id: networkId, count: 1, has_stack_id: true, stack_id: stackId })
const world = { getBlock: (x, y, z) => ({ known: true, name: y < 65 ? 'minecraft:stone' : 'minecraft:air', position: { x, y, z }, properties: {}, extra: [], boundingBox: y < 65 ? 'block' : 'empty' }) }
const nativePhysics = createPhysics({ world, version: '1.26.60' })
function fixture ({ health = 20, weaponSlot = 0, noWeapon = false, equipConfirmed = true, useNative = false, testContext, noHopReceipt = false, hopProof = null, previewDenied = null, freshInput = false, inputReceipt = true, simulatedWall = false, onSleep = null, onAttack = null, ...options } = {}) {
  let time = 0; let tick = freshInput ? null : 1000n; let sent = 0; let running = false; let ordinarySending = false; let getInputCalls = 0; let movement = null; let melee
  const wallBase = Date.now(), modelWall = () => simulatedWall ? wallBase + time : Date.now()
  const state = { profile: 'bot', realm: { id: '21225335' }, connectionId: 'melee-fixture', startedAt: 'fixture-start', runtimeEntityId: '1', phase: 'spawned', dimension: 'overworld', gameMode: 'survival', health, position: { x: 0.5, y: 66.62, z: 0.5 }, rawSelectedSlot: 0, rawServerSelectedSlot: 0, inventory: { known: true }, lifecycle: { deathId: 0 }, rotation: { yaw: -90, pitch: 0 }, positionSource: 'server_post_move', positionUpdatedAt: 1, rawServerPositionUpdatedAt: 1 }
  const rawState = structuredClone(state); const origin = structuredClone(state)
  const publish = prediction => { const stamp = new Date(modelWall()).toISOString(); state.position = structuredClone(prediction.position); state.predicted = { ...structuredClone(prediction), source: 'client_prediction', serverConfirmed: false, updatedAt: stamp }; state.positionSource = 'client_prediction'; state.positionServerConfirmed = false; state.positionUpdatedAt = stamp }
  const modelPose = () => { const physical = nativePhysics.fromServer({ ...state, positionSource: 'server_post_move', predicted: null }); publish({ position: structuredClone(state.position), feetPosition: physical.position, velocity: physical.velocity, onGround: physical.onGround, physicsState: physical }) }
  const target = { runtimeId: '70', uniqueId: '-700', kind: 'mob', entityType: 'minecraft:zombie', hostile: true, alive: true, positionKnown: true, dimension: 'overworld', position: { x: 2.2, y: 65, z: 0.5 }, positionSource: 'move_entity' }
  const actors = [target]; const blocks = new Map(); const packets = []; const attacks = []; const equips = []
  const bag = new Map(Array.from({ length: 36 }, (_, i) => [i, air()])); if (!noWeapon) bag.set(weaponSlot, rawItem(300, 40))
  const names = new Map([[300, 'minecraft:wooden_sword'], [301, 'minecraft:netherite_sword'], [302, 'minecraft:netherite_axe']])
  const items = () => [...bag].filter(([, r]) => r.count).map(([slot, r]) => ({ slot, name: names.get(r.network_id), count: r.count, stackId: r.stack_id }))
  const crafting = { snapshot: () => ({ authority: true, inventoryKnown: true, pendingRequestId: null, openContainer: null, inventory: items() }), rawItem: slot => bag.has(slot) ? structuredClone(bag.get(slot)) : null }
  const client = { queue: (name, params) => {
    packets.push({ at: time, name, params: structuredClone(params), ordinary: ordinarySending })
    if (name === 'player_auth_input') return noHopReceipt && !ordinarySending ? undefined : inputReceipt || !ordinarySending ? { tick: params.tick } : undefined
    if (name === 'mob_equipment') { state.rawSelectedSlot = state.rawServerSelectedSlot = params.selected_slot; rawState.rawSelectedSlot = rawState.rawServerSelectedSlot = params.selected_slot; melee?.applyPacket(name, params) }
    if (name === 'inventory_transaction') { const m = movement?.snapshot(); attacks.push({ at: time, params: structuredClone(params), movement: m, position: structuredClone(state.position) }); onAttack?.({ melee, state, rawState, target, actors, attacks, bag, observe }) }
  } }
  const observe = (name, packet) => melee.applyPacket(name, packet)
  const queueNormalInput = () => {
    const aim = input.aim ?? { x: 2.2, y: 65.9, z: 0.5 }; const dx = aim.x - state.position.x, dy = aim.y - state.position.y, dz = aim.z - state.position.z
    const next = (tick ?? 1000n) + 1n; const packet = buildStationaryInput({ position: state.position, yaw: Math.atan2(-dx, dz) * 180 / Math.PI, pitch: -Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI, tick: next })
    ordinarySending = true; const receipt = client.queue('player_auth_input', packet); ordinarySending = false
    if (receipt?.tick === next) { tick = next; sent++; if (state.positionSource === 'client_prediction') publish(state.predicted) }
  }
  const input = { lookAt: p => { input.aim = structuredClone(p) }, start: () => { running = true; queueNormalInput() }, stop: () => { running = false }, stats: () => ({ running, sent, tick: tick == null ? undefined : String(tick), target: null, lastError: null }) }
  if (useNative) {
    testContext.mock.timers.enable({ apis: ['setInterval'] })
    movement = createMovement({ world, physics: nativePhysics, version: '1.26.60', startGame: { current_tick: 1000n }, startGameReceivedAt: 0, clock: () => time, getState: () => ({ ...structuredClone(origin), health: state.health, dead: state.dead }), client, onPrediction: publish })
    testContext.after(() => movement.stop())
  }
  melee = createMeleeCombat({ client, getState: () => state, getRawState: () => rawState, world: { getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? world.getBlock(x, y, z) }, entities: { snapshot: () => structuredClone(actors) }, crafting,
    equip: async slot => { equips.push(slot); if (equipConfirmed) { const r = bag.get(slot), old = bag.get(0); bag.set(0, r); bag.set(slot, old) }; return { serverConfirmed: equipConfirmed } }, getInput: () => { if (movement?.snapshot().running) throw new Error('Generic input requested during active native hop'); getInputCalls++; return input },
    ...(useNative ? { previewHop: p => previewDenied ? { ready: false, reason: previewDenied } : movement.previewHop(p), startHop: p => movement.startHop(p), getMovement: () => hopProof ? hopProof(movement.snapshot()) : movement.snapshot(), stopHop: (reason, hopId) => { if (movement.snapshot().criticalHopId === hopId) movement.stop(reason) } } : {}),
    now: () => time, wallNow: modelWall, sleep: async (ms, signal) => { if (signal?.aborted) throw new Error('aborted'); time += ms; if (useNative) testContext.mock.timers.tick(ms); if (running) queueNormalInput(); onSleep?.({ melee, state, rawState, target, actors, bag, blocks, time, observe, movement }); await turn(); if (signal?.aborted) throw new Error('aborted') }, ...options })
  return { melee, state, rawState, target, actors, bag, blocks, packets, attacks, equips, input, movement, observe, modelPose, crafting, getInputCalls: () => getInputCalls }
}

test('a perched End dragon is reachable at its observed anchor only within the normal three metres and clear sight', () => {
  const f = fixture({ missionTarget: t => t.entityType === 'minecraft:ender_dragon' })
  f.state.dimension = f.rawState.dimension = 'end'
  Object.assign(f.target, { entityType: 'minecraft:ender_dragon', dimension: 'end', position: { x: 0.2, y: 69.1, z: -0.3 } })
  const preview = () => f.melee.preview('70', { critical: false })
  assert.equal(preview().ready, true, JSON.stringify(preview()))
  f.target.position.y = 69.8
  assert.equal(preview().code, 'OUT_OF_REACH')
  f.target.position.y = 69.1
  f.blocks.set('0,67,0', { known: false })
  assert.equal(preview().code, 'LOS_BLOCKED')
  assert.equal(f.attacks.length, 0)
})

test('melee uses lightweight inventory and individual death observations while retaining full actor sight guards', async () => {
  let snapshots = 0, gets = 0, inventoryReads = 0, statusReads = 0
  const f = fixture({
    entities: { snapshot: () => { snapshots++; return structuredClone(f.actors) }, get: runtimeId => { gets++; return structuredClone(f.actors.find(actor => actor.runtimeId === runtimeId) ?? null) } },
    onAttack: ({ target, observe }) => { target.alive = false; observe('entity_event', { runtime_entity_id: '70', event_id: 'death_animation' }) }
  })
  const observedInventory = f.crafting.snapshot
  f.crafting.inventorySnapshot = () => { inventoryReads++; return observedInventory() }
  f.crafting.status = () => { statusReads++; const { inventory, ...status } = observedInventory(); return status }
  f.crafting.snapshot = () => { throw new Error('Combat must not enumerate recipes') }
  const result = await f.melee.engage('70', { critical: false, maxHits: 2, durationMs: 2000 })
  assert.equal(result.targetDead, true); assert.equal(result.hitsRequested, 1)
  assert.ok(inventoryReads > 0); assert.ok(statusReads > 0); assert.ok(gets > 0); assert.ok(snapshots > 0)
})

test('ordinary preview skips hop simulation while default preview keeps it and all attack guards remain active', t => {
  let hops = 0
  const f = fixture({ useNative: true, testContext: t, previewHop: options => { hops++; return f.movement.previewHop(options) } })
  const ordinary = f.melee.preview('70', { critical: false })
  assert.equal(ordinary.ready, true); assert.equal(ordinary.criticalHop.ready, false); assert.equal(hops, 0)
  assert.equal(f.melee.preview('70').criticalHop.ready, true); assert.equal(hops, 1)
  f.blocks.set('1,66,0', { known: false })
  assert.equal(f.melee.preview('70', { critical: false }).code, 'LOS_BLOCKED')
  assert.equal(hops, 1); assert.equal(f.packets.length, 0)
})

test('a sent hotbar selection permits ordinary melee only for the same observed stack without claiming a confirmed hit', async () => {
  const f = fixture({ weaponSlot: 1, equip: async slot => {
    f.state.rawSelectedSlot = f.state.rawServerSelectedSlot = slot
    f.rawState.rawSelectedSlot = f.rawState.rawServerSelectedSlot = slot
    return { phase: 'completed', slot, sourceSlot: slot, selectionSent: true, selectedSlotChanged: true, serverConfirmed: false, confirmedBy: null }
  } })
  const result = await f.melee.engage('70', { critical: false, maxHits: 1, durationMs: 2000 })
  assert.equal(result.hitsRequested, 1); assert.equal(result.serverConfirmed, false)
  assert.equal(result.attempts[0].hitConfirmed, false); assert.equal(result.attempts[0].serverConfirmed, false)
  assert.equal(f.attacks[0].params.transaction.transaction_data.hotbar_slot, 1)
  assert.equal(f.attacks[0].params.transaction.transaction_data.held_item.stack_id, 40)
})

test('a hotbar selection flag cannot bypass melee slot, stack, inventory or life checks', async () => {
  for (const change of [
    (f, result) => { result.selectionSent = false },
    (f, result) => { result.phase = 'stopped' },
    (f, result) => { result.slot = 2 },
    (f, result) => { result.sourceSlot = 2 },
    f => { f.state.rawServerSelectedSlot = 0 },
    f => { f.bag.get(1).stack_id++ },
    f => { f.state.inventory.known = false },
    f => { f.state.lifecycle.deathId++; f.rawState.lifecycle.deathId++ }
  ]) {
    const f = fixture({ weaponSlot: 1, equip: async slot => {
      f.state.rawSelectedSlot = f.state.rawServerSelectedSlot = slot
      f.rawState.rawSelectedSlot = f.rawState.rawServerSelectedSlot = slot
      const result = { phase: 'completed', slot, sourceSlot: slot, selectionSent: true, serverConfirmed: false }
      change(f, result); return result
    } })
    const result = await f.melee.engage('70', { critical: false, maxHits: 1, durationMs: 2000 })
    assert.equal(result.hitsRequested, 0, JSON.stringify(result)); assert.equal(f.attacks.length, 0); assert.equal(result.serverConfirmed, false)
  }
})

test('near current trusted working reach, alive>0 and no players/passive targets; raw remains an anchor', async () => {
  const f = fixture({ health: 1 }); assert.equal(f.melee.preview('70').ready, true)
  f.rawState.position.x = -8; f.modelPose()
  const preview = f.melee.preview('70'); assert.equal(preview.ready, true); assert.ok(preview.rawDistance > 2.8); assert.equal(preview.rawAnchor.usedForCurrentGeometry, false)
  const r = await f.melee.engage('70', { critical: false, maxHits: 1, durationMs: 2000 }); assert.equal(r.hitsRequested, 1); assert.equal(r.serverConfirmed, false)
  for (const change of [{ entityType: 'minecraft:player', kind: 'player' }, { entityType: 'minecraft:cow', hostile: false }, { uniqueId: '' }, { positionKnown: false }, { dimension: 'nether' }]) { const p = fixture(); Object.assign(p.target, change); assert.equal(p.melee.preview('70').ready, false) }
})
test('public melee denies forged, stale, future, mismatched and unscoped current models before any input or attack', () => {
  const invalid = [
    f => { f.state.predicted = null },
    f => { f.state.predicted.position.x += 0.01 },
    f => { f.state.predicted.physicsState.position.y += 0.01 },
    f => { f.state.predicted.physicsState.velocity.x = NaN },
    f => { f.state.predicted.velocity = { ...f.state.predicted.velocity, x: f.state.predicted.velocity.x + 0.01 } },
    f => { f.state.predicted.onGround = !f.state.predicted.onGround },
    f => { f.state.positionUpdatedAt = f.state.predicted.updatedAt = new Date(Date.now() - 201).toISOString() },
    f => { f.state.positionUpdatedAt = f.state.predicted.updatedAt = new Date(Date.now() + 1000).toISOString() },
    f => { f.state.predicted.updatedAt = 'not-a-date' },
    f => { f.state.positionUpdatedAt = 1 },
    f => { f.state.predicted.serverConfirmed = true },
    f => { f.state.positionSource = 'untrusted_pose' },
    f => { f.rawState.connectionId = 'old-connection' },
    f => { f.rawState.lifecycle.deathId++ },
    f => { f.rawState.health = 0 },
    f => { f.rawState.position.x = NaN }
  ]
  for (const mutate of invalid) {
    const f = fixture(); f.modelPose(); mutate(f)
    assert.equal(f.melee.preview('70').ready, false)
    assert.equal(f.packets.length, 0)
  }
  const received = fixture(); received.rawState.position.x = -8
  assert.equal(received.melee.preview('70').code, 'POSE_UNTRUSTED', 'an authoritative label cannot hide a different current pose')
})
test('repeated ordinary melee retains its own real neutral producer through650ms instead of requiring external idle freshness', async () => {
  const f = fixture({ simulatedWall: true, cooldownMs: 650 }); f.rawState.position.x = -8; f.modelPose()
  const result = await f.melee.engage('70', { critical: false, maxHits: 2, durationMs: 3000 })
  assert.equal(result.hitsRequested, 2, JSON.stringify(result))
  assert.ok(f.attacks[1].at - f.attacks[0].at >= 650)
  assert.ok(f.packets.filter(packet => packet.name === 'player_auth_input').length > 20)
  assert.equal(f.input.stats().running, false)
  assert.equal(result.serverConfirmed, false)
})
test('a sword can clear a backed ladder toward a slime but cannot swing through the plate or an unknown wall', () => {
  const f = fixture()
  f.target.entityType = 'minecraft:slime'
  const rung = facing_direction => ({ known: true, name: 'minecraft:ladder', boundingBox: 'empty', extra: [], properties: { facing_direction } })
  const stone = { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [] }
  const preview = () => f.melee.preview('70', { critical: false })
  f.blocks.set('0,66,0', rung(3))
  f.blocks.set('0,66,-1', stone)
  assert.equal(preview().ready, true, JSON.stringify(preview()))
  f.blocks.set('0,66,-1', { known: false })
  assert.equal(preview().code, 'LOS_BLOCKED')
  f.blocks.set('0,66,0', rung(4))
  f.blocks.set('1,66,0', stone)
  assert.equal(preview().code, 'LOS_BLOCKED')
})

test('known blocked/unknown LOS and actual player/friendly aim interceptors prevent melee', () => {
  const f = fixture(); f.blocks.set('1,66,0', { known: false }); assert.equal(f.melee.preview('70').code, 'LOS_BLOCKED')
  const p = fixture(); p.actors.push({ ...p.target, runtimeId: '71', uniqueId: '-701', kind: 'player', entityType: 'minecraft:player', position: { x: 1.3, y: 65, z: 0.5 } }); assert.equal(p.melee.preview('70').code, 'FRIENDLY_IN_PATH')
  const friendly = fixture(); friendly.actors.push({ ...friendly.target, runtimeId: '71', uniqueId: '-701', entityType: 'minecraft:cow', hostile: false, position: { x: 1.3, y: 65, z: 0.5 } }); assert.equal(friendly.melee.preview('70').code, 'FRIENDLY_IN_PATH')
  // Experience orbs between attacker and hostile are non-intercepting entities (live 2026-11-25).
  for (const orbType of ['minecraft:xp_orb', 'minecraft:experience_orb', 'minecraft:xp_bottle']) {
    const orb = fixture(); orb.actors.push({ ...orb.target, runtimeId: '71', uniqueId: '-701', kind: 'entity', entityType: orbType, hostile: false, position: { x: 1.3, y: 65, z: 0.5 } })
    assert.equal(orb.melee.preview('70').ready, true, `${orbType} must not trigger FRIENDLY_IN_PATH`)
  }
})

test('known coplayer five metres off the existing melee ray permits NPC combat while unknown player scope or position fails closed', async () => {
  const f = fixture(), player = { ...f.target, runtimeId: '71', uniqueId: '-701', kind: 'player', entityType: 'minecraft:player', hostile: false, position: { x: 0.5, y: 65, z: 5.5 } }
  f.actors.push(player)
  assert.equal(f.melee.preview('70').ready, true)
  const result = await f.melee.engage('70', { critical: false, maxHits: 1, durationMs: 2000 })
  assert.equal(result.hitsRequested, 1)
  assert.equal(String(f.attacks[0].params.transaction.transaction_data.entity_runtime_id), '70')
  for (const change of [{ positionKnown: false }, { position: null }, { runtimeId: null }, { dimension: null }]) {
    const blocked = fixture(); blocked.actors.push({ ...player, ...change })
    assert.equal(blocked.melee.preview('70').code, 'ACTOR_UNKNOWN', JSON.stringify(change))
  }
  assert.equal(f.melee.preview('71').code, 'INVALID_TARGET')
})
test('highest Bedrock weapon equips with real server proof; unconfirmed equip sends no attack', async () => {
  const f = fixture(); f.bag.set(14, rawItem(301, 42)); const r = await f.melee.engage('70', { critical: false, maxHits: 1, durationMs: 2000 })
  assert.deepEqual(f.equips, [14]); assert.equal(f.attacks[0].params.transaction.transaction_data.held_item.network_id, 301); assert.equal(r.attempts[0].provenNormalDamage, 9)
  const bad = fixture({ weaponSlot: 14, equipConfirmed: false }); const result = await bad.melee.engage('70', { critical: false, maxHits: 1, durationMs: 2000 }); assert.equal(result.code, 'EQUIP_UNCONFIRMED'); assert.equal(bad.attacks.length, 0)
})
test('a stationary blaze strike holds the received shield before normal input, without inventing a block or hit', async () => {
  for (const armor of [{ known: true, offhand: { name: 'minecraft:shield' } },
    { known: false, offhand: { name: 'minecraft:shield' } }, { known: true, offhand: { name: 'minecraft:totem_of_undying' } }]) {
    const f = fixture({ freshInput: true, postArmor: () => armor })
    f.target.entityType = 'minecraft:blaze'
    f.state.dimension = f.rawState.dimension = f.target.dimension = 'nether'
    const active = armor.known && armor.offhand.name === 'minecraft:shield'
    const start = f.input.start
    let sneak = false
    f.input.setStationarySneak = b => { sneak = b }
    f.input.start = () => { assert.equal(sneak, active); start() }
    const result = await f.melee.engage('70', { critical: false, maxHits: 1, durationMs: 2000 })
    assert.equal(f.attacks.length, 1)
    assert.equal(result.attempts[0].hitConfirmed, false)
    assert.equal(f.input.stats().running, false)
  }
})

test('ordinary fallback queues a real aimed input tick before normal 1.26.60 entity-use attack', async () => {
  const f = fixture({ freshInput: true }); const result = await f.melee.engage('70', { critical: false, maxHits: 1, durationMs: 2000 })
  assert.equal(f.attacks.length, 1); assert.equal(result.attempts[0].criticalAttempt, false); assert.equal(result.attempts[0].hitConfirmed, false); assert.ok(f.packets.findIndex(p => p.name === 'player_auth_input') < f.packets.findIndex(p => p.name === 'inventory_transaction'))
  const serializer = createSerializer('1.26.60'), parser = createDeserializer('1.26.60'); const packet = f.attacks[0]
  const decoded = parser.parsePacketBuffer(serializer.createPacketBuffer({ name: 'inventory_transaction', params: packet.params })).data.params
  assert.equal(decoded.transaction.transaction_type, 'item_use_on_entity'); assert.equal(decoded.transaction.transaction_data.action_type, 'attack'); assert.equal(String(decoded.transaction.transaction_data.entity_runtime_id), '70'); assert.equal(decoded.transaction.transaction_data.hotbar_slot, 0)
  assert.equal(result.serverConfirmed, false); assert.equal(result.botCausedDeath, null)
  const noReceipt = fixture({ inputReceipt: false }); assert.equal((await noReceipt.melee.engage('70', { critical: false, maxHits: 1, durationMs: 2000 })).code, 'INPUT_UNCONFIRMED'); assert.equal(noReceipt.attacks.length, 0)
})
test('native single-hop critical is requested only on an actually queued descending airborne frame', async t => {
  const f = fixture({ useNative: true, testContext: t }); const result = await f.melee.engage('70', { maxHits: 1, durationMs: 3000 })
  assert.equal(f.attacks.length, 1, JSON.stringify(result)); const hit = f.attacks[0]; const proof = hit.movement
  assert.equal(proof.route.operation, 'critical_hop'); assert.equal(proof.queuedReceiptConfirmed, true); assert.ok(proof.physicsState.velocity.y < 0); assert.equal(proof.physicsState.onGround, false); assert.ok(f.packets.some(p => p.name === 'player_auth_input' && String(p.params.tick) === proof.queuedTick))
  assert.equal(result.attempts[0].criticalAttempt, true); assert.equal(result.attempts[0].criticalHitConfirmed, false); assert.equal(result.serverConfirmed, false); assert.equal(f.getInputCalls(), 0)
  assert.equal(f.packets.filter(p => p.name === 'player_auth_input' && p.params.input_data.includes('start_jumping')).length, 1)
  assert.equal(f.movement.snapshot().physicsState.onGround, true)
})

test('successive real Native critical hops overlap their ascent with cooldown but request hits only at least650ms apart', async t => {
  const f = fixture({ useNative: true, testContext: t, cooldownMs: 650 })
  const result = await f.melee.engage('70', { maxHits: 3, durationMs: 4000 })
  assert.equal(result.hitsRequested, 3, JSON.stringify(result))
  assert.ok(result.attempts.every(attempt => attempt.criticalAttempt === true && attempt.criticalHitConfirmed === false))
  for (let index = 1; index < f.attacks.length; index++) {
    const spacing = f.attacks[index].at - f.attacks[index - 1].at
    assert.ok(spacing >= 650 && spacing <= 750, String(spacing))
  }
  assert.equal(f.packets.filter(packet => packet.name === 'player_auth_input' && packet.params.input_data.includes('start_jumping')).length, 3)
  assert.ok(f.attacks.every(attack => attack.movement.queuedReceiptConfirmed && attack.movement.physicsState.velocity.y < -0.001 && !attack.movement.physicsState.onGround))
  assert.equal(f.movement.snapshot().onGround, true)
  assert.equal(result.serverConfirmed, false)
  t.diagnostic(`actual Native critical request times: ${f.attacks.map(attack => attack.at).join(', ')}ms`)
})

test('knockback outside both actual hit poses tracks privately until the owned Native hop lands, then hands back out-of-reach', async t => {
  const f = fixture({ useNative: true, testContext: t, onAttack: ({ target }) => { target.position.x = 4 } })
  const result = await f.melee.engage('70', { maxHits: 3, durationMs: 3000 })
  assert.equal(result.hitsRequested, 1, JSON.stringify(result))
  assert.equal(result.outcome, 'out_of_reach')
  assert.equal(f.movement.snapshot().onGround, true, 'the physical hop lands before an approach can take ownership')
  assert.equal(f.getInputCalls(), 0)
  assert.equal(f.melee.preview('70').outcome, 'out_of_reach', 'normal range admission remains2.8')
})

test('initial getAim callback may track a just-knocked-away bound NPC during admitted hop startup without an out-of-reach attack', async t => {
  let f
  f = fixture({ useNative: true, testContext: t, startHop: options => { f.target.position.x = 4; return f.movement.startHop(options) } })
  assert.equal(f.melee.preview('70').ready, true)
  const result = await f.melee.engage('70', { maxHits: 1, durationMs: 3000 })
  assert.equal(result.hitsRequested, 0, JSON.stringify(result))
  assert.equal(result.outcome, 'out_of_reach')
  assert.equal(f.movement.snapshot().onGround, true)
  assert.equal(f.getInputCalls(), 0)
})

test('a target knocked beyond the private16m aim bound gets no far aim or hit while its existing Native hop still lands', async t => {
  let f; const aims = []
  f = fixture({ useNative: true, testContext: t, onAttack: ({ target }) => { target.position.x = 20 }, startHop: options => f.movement.startHop({ ...options, getAim: () => { const point = options.getAim(); aims.push(structuredClone(point)); return point } }) })
  const result = await f.melee.engage('70', { maxHits: 3, durationMs: 3000 })
  assert.equal(result.hitsRequested, 1); assert.equal(result.outcome, 'out_of_reach')
  assert.equal(f.movement.snapshot().onGround, true)
  assert.ok(aims.every(point => Math.hypot(point.x - f.rawState.position.x, point.y - f.rawState.position.y, point.z - f.rawState.position.z) <= 16))
})

test('owned-hop private tracking never bypasses UID/type/life/death/weapon or actual receipt checks', async t => {
  for (const mode of ['uid', 'type', 'life', 'death', 'weapon', 'receipt']) await t.test(mode, async t => {
    let receiptLost = false
    const f = fixture({ useNative: true, testContext: t, hopProof: motion => receiptLost ? { ...motion, queuedReceiptConfirmed: false } : motion, onAttack: ({ target, state, rawState, bag, observe }) => {
      target.position.x = 4
      if (mode === 'uid') target.uniqueId = '-replacement'
      if (mode === 'type') target.entityType = 'minecraft:skeleton'
      if (mode === 'life') { state.lifecycle.deathId++; rawState.lifecycle.deathId++; observe('set_entity_data', {}) }
      if (mode === 'death') { state.health = rawState.health = 0; observe('update_attributes', { runtime_entity_id: 1n, attributes: [{ name: 'minecraft:health', current: 0 }] }) }
      if (mode === 'weapon') bag.set(0, rawItem(301, 99))
      if (mode === 'receipt') receiptLost = true
    } })
    const result = await f.melee.engage('70', { maxHits: 3, durationMs: 3000 })
    assert.equal(result.hitsRequested, 1, JSON.stringify(result))
    assert.equal(result.serverConfirmed, false); assert.equal(result.targetDead, false)
    assert.equal(result.attempts[0].criticalHitConfirmed, false)
    if (mode === 'receipt') assert.equal(f.movement.snapshot().onGround, true)
  })
})
test('missing real receipt proof waits for the native landing and falls back to ordinary hit', async t => {
  const f = fixture({ useNative: true, testContext: t, noHopReceipt: true }); const result = await f.melee.engage('70', { maxHits: 1, durationMs: 3000 })
  assert.equal(f.attacks.length, 1); assert.equal(result.attempts[0].criticalAttempt, false); assert.equal(f.movement.snapshot().physicsState.onGround, true); assert.equal(f.getInputCalls(), 2, 'ordinary acquisition plus current-owner recheck after landing')
})
test('critical waits until descent also brings the working body back inside actual 3.0 reach', async t => {
  const f = fixture({ useNative: true, testContext: t }); f.target.position.x = 3.1
  const result = await f.melee.engage('70', { maxHits: 1, durationMs: 3000 })
  assert.equal(result.attempts[0].criticalAttempt, true, JSON.stringify(result)); const eye = f.attacks[0].position; const aim = { ...f.target.position, y: f.target.position.y + 0.9 }
  assert.ok(Math.hypot(eye.x - aim.x, eye.y - aim.y, eye.z - aim.z) <= 3.0); assert.ok(f.attacks[0].movement.velocity.y < 0)
})
test('native critical at HP1 is permitted, and positive damage during a hop does not cancel the whole fight', async t => {
  let damaged = false
  const f = fixture({ useNative: true, testContext: t, onSleep: ({ state, rawState, movement, observe }) => { if (!damaged && movement.snapshot().onGround === false) { damaged = true; state.health = rawState.health = 1; observe('update_attributes', { runtime_entity_id: 1n, attributes: [{ name: 'minecraft:health', current: 1 }] }) } } })
  const result = await f.melee.engage('70', { maxHits: 1, durationMs: 3000 })
  assert.equal(result.hitsRequested, 1, JSON.stringify(result)); assert.equal(f.state.health, 1); assert.notEqual(result.code, 'NOT_ALIVE'); assert.equal(result.targetDead, false)
})
test('water/roof/unknown hop rejection uses ordinary fallback without inventing a jump or critical', async t => {
  const f = fixture({ useNative: true, testContext: t, previewDenied: 'known water / unknown roof' }); const r = await f.melee.engage('70', { maxHits: 1, durationMs: 2000 })
  assert.equal(r.attempts[0].criticalAttempt, false); assert.equal(f.packets.filter(p => p.params?.input_data?.includes('start_jumping')).length, 0); assert.equal(f.getInputCalls(), 2, 'ordinary acquisition plus current-owner recheck')
})
test('critical-proof helper rejects stale, rising, landed, wet, wrong-hop and mismatched-body frames', () => {
  const valid = { criticalHopId: 1, route: { operation: 'critical_hop' }, phase: 'moving', running: true, queuedReceiptConfirmed: true, queuedTick: '123', queuedAt: 1000, onGround: false, velocity: { x: 0, y: -0.1, z: 0 }, physicsState: { position: { x: 0.5, y: 66, z: 0.5 }, velocity: { x: 0, y: -0.1, z: 0 }, onGround: false } }; const options = { wallNow: 1000, workingPosition: { x: 0.5, y: 67.62, z: 0.5 } }
  const previous = { criticalHopId: 1, tick: '122', queuedAt: 950, position: { x: 0.5, y: 67.72, z: 0.5 }, packetY: Math.fround(67.72), receiptConfirmed: true, onGround: false }
  const current = { criticalHopId: 1, tick: '123', queuedAt: 1000, position: { x: 0.5, y: 67.62, z: 0.5 }, packetY: Math.fround(67.62), receiptConfirmed: true, onGround: false }
  valid.criticalHopQueuedPair = { criticalHopId: 1, previous, current, deltaY: current.packetY - previous.packetY }
  assert.equal(descendingCriticalFrame(valid, 1, options), true)
  for (const mutate of [m => { m.queuedAt = 700 }, m => { m.queuedReceiptConfirmed = false }, m => { m.criticalHopId = 2 }, m => { m.physicsState.velocity.y = 0.1; m.velocity.y = 0.1 }, m => { m.physicsState.onGround = true }, m => { m.physicsState.isInWater = true }, m => { m.physicsState.position.x = 4 }, m => { m.phase = 'stopped' }]) { const m = structuredClone(valid); mutate(m); assert.equal(descendingCriticalFrame(m, 1, options), false) }
})
test('damage alone does not cancel repeated melee and normal cooldown remains 600-750ms', async () => {
  const f = fixture({ cooldownMs: 650, health: 2, onAttack: ({ state, rawState, attacks }) => { if (attacks.length === 1) { state.health = rawState.health = 1 } } }); const r = await f.melee.engage('70', { critical: false, maxHits: 3, durationMs: 4000 })
  assert.equal(r.hitsRequested, 3); assert.equal(f.state.health, 1); for (let i = 1; i < f.attacks.length; i++) assert.ok(f.attacks[i].at - f.attacks[i - 1].at >= 650)
})
test('server death of the bound target stops further attacks without claiming our damage attribution', async () => {
  const f = fixture({ onAttack: ({ attacks, observe }) => { if (attacks.length === 2) observe('update_attributes', { runtime_entity_id: 70n, attributes: [{ name: 'minecraft:health', current: 0 }] }) } }); const r = await f.melee.engage('70', { critical: false, maxHits: 5, durationMs: 6000 })
  assert.equal(r.code, 'TARGET_DEAD'); assert.equal(r.serverConfirmed, true); assert.equal(r.hitsRequested, 2); assert.equal(r.botCausedDeath, null); assert.equal(r.attempts.every(a => !a.hitConfirmed), true)
})
test('runtime identity reuse, far movement and despawn are not a server-confirmed kill', async () => {
  const changed = fixture({ onAttack: ({ target, observe }) => { target.uniqueId = '-999'; observe('entity_event', { runtime_entity_id: 70n, event_id: 'death_animation' }) } }); const a = await changed.melee.engage('70', { critical: false, maxHits: 3, durationMs: 4000 }); assert.equal(a.code, 'TARGET_CHANGED'); assert.equal(a.targetDead, false)
  const far = fixture({ onAttack: ({ target }) => { target.position.x = 10 } }); const b = await far.melee.engage('70', { critical: false, maxHits: 3, durationMs: 4000 }); assert.equal(b.outcome, 'out_of_reach'); assert.equal(b.targetDead, false)
  const removed = fixture({ onAttack: ({ observe }) => observe('remove_entity', { entity_id_self: -700n }) }); const c = await removed.melee.engage('70', { critical: false, maxHits: 3, durationMs: 4000 }); assert.equal(c.code, 'TARGET_REMOVED'); assert.equal(c.serverConfirmed, false)
})
test('natural attacker death, respawn/scope change and cancel stop subsequent attack requests', async () => {
  for (const mode of ['death', 'respawn', 'scope', 'cancel']) { const f = fixture({ onAttack: ({ melee, state, rawState, observe }) => { if (mode === 'death') { state.health = rawState.health = 0; state.dead = true; observe('update_attributes', { runtime_entity_id: 1n, attributes: [{ name: 'minecraft:health', current: 0 }] }) } else if (mode === 'respawn') observe('respawn', {}); else if (mode === 'scope') { state.connectionId = rawState.connectionId = 'replacement'; observe('set_entity_data', {}) } else melee.cancel('fixture cancel') } }); const r = await f.melee.engage('70', { critical: false, maxHits: 3, durationMs: 4000 }); assert.equal(r.hitsRequested, 1); assert.equal(r.targetDead, false) }
})
test('fists fallback attacks using the actual empty hand at positive critical health', async () => {
  const f = fixture({ noWeapon: true, health: 1 }); const r = await f.melee.engage('70', { critical: false, maxHits: 1, durationMs: 2000 })
  assert.equal(r.attempts[0].weapon, 'minecraft:air'); assert.equal(f.attacks[0].params.transaction.transaction_data.held_item.network_id, 0); assert.equal(f.attacks[0].params.transaction.transaction_data.held_item.count, 0)
})

test('a target forecast to walk out of reach before the descent gets an immediate ordinary hit instead of a wasted hop', async t => {
  let f
  const entities = velocity => ({ snapshot: () => structuredClone(f.actors), motion: id => id === '70' ? { velocity, stationary: false } : null })
  f = fixture({ useNative: true, testContext: t, entities: entities({ x: 0.45, y: 0, z: 0 }) })
  const away = await f.melee.engage('70', { maxHits: 1, durationMs: 3000 })
  assert.equal(away.hitsRequested, 1, JSON.stringify(away))
  assert.equal(away.attempts[0].criticalAttempt, false)
  assert.equal(f.packets.filter(p => p.name === 'player_auth_input' && p.params.input_data.includes('start_jumping')).length, 0)
})

test('a stationary or slowly approaching target still receives the descending critical hit', async t => {
  let f
  f = fixture({ useNative: true, testContext: t, entities: { snapshot: () => structuredClone(f.actors), motion: () => ({ velocity: { x: -0.05, y: 0, z: 0 }, stationary: false }) } })
  const result = await f.melee.engage('70', { maxHits: 1, durationMs: 3000 })
  assert.equal(f.attacks.length, 1, JSON.stringify(result))
  assert.equal(result.attempts[0].criticalAttempt, true)
  assert.ok(f.attacks[0].movement.physicsState.velocity.y < 0)
})
test('a model pose a tick stale at the input handover waits for the next fresh frame, but a pose that never refreshes still stops with no attack', async () => {
  let refreshed = false
  const f = fixture({ simulatedWall: true, onSleep: ({ time }) => { if (!refreshed && time >= 50) { refreshed = true; f.modelPose() } } })
  f.rawState.position.x = -8; f.modelPose()
  f.state.positionUpdatedAt = f.state.predicted.updatedAt = new Date(Date.parse(f.state.predicted.updatedAt) - 300).toISOString()
  assert.equal(f.melee.preview('70').code, 'POSE_UNTRUSTED')
  const r = await f.melee.engage('70', { critical: false, maxHits: 1, durationMs: 3000 })
  assert.equal(refreshed, true); assert.equal(r.hitsRequested, 1, JSON.stringify(r)); assert.equal(f.attacks.length, 1)
  const stale = fixture({ simulatedWall: true }); stale.rawState.position.x = -8; stale.modelPose()
  stale.state.positionUpdatedAt = stale.state.predicted.updatedAt = new Date(Date.parse(stale.state.predicted.updatedAt) - 300).toISOString()
  await assert.rejects(stale.melee.engage('70', { critical: false, maxHits: 1, durationMs: 3000 }), e => e.code === 'POSE_UNTRUSTED')
  assert.equal(stale.attacks.length, 0)
})
test('default melee spams: plain hits go out about every 100ms (Bedrock has no attack cooldown)', async () => {
  const f = fixture()
  const r = await f.melee.engage('70', { critical: false, maxHits: 4, durationMs: 3000 })
  assert.equal(r.hitsRequested, 4)
  for (let i = 1; i < f.attacks.length; i++) { const gap = f.attacks[i].at - f.attacks[i - 1].at; assert.ok(gap >= 100 && gap < 300, String(gap)) }
})

test('a swing passes through vines and other hanging plants, not through a solid block of the same cell', () => {
  for (const name of ['vine', 'glow_lichen', 'cave_vines', 'hanging_roots']) {
    const f = fixture(); f.blocks.set('1,66,0', { known: true, name: 'minecraft:' + name, boundingBox: 'empty', extra: [] })
    assert.notEqual(f.melee.preview('70').code, 'LOS_BLOCKED', name)
  }
  const solid = fixture(); solid.blocks.set('1,66,0', { known: true, name: 'minecraft:vine', boundingBox: 'block', extra: [] })
  assert.equal(solid.melee.preview('70').code, 'LOS_BLOCKED')
  const wet = fixture(); wet.blocks.set('1,66,0', { known: true, name: 'minecraft:vine', boundingBox: 'empty', extra: [{ name: 'minecraft:water' }] })
  assert.equal(wet.melee.preview('70').code, 'LOS_BLOCKED')
})

// Live 2026-11-19 18:39:43-18:39:47 JST: each burst at a zombie ended OUT_OF_REACH on the knockback of its own hit.
test('a target knocked just out of reach by the hit is waited for; the same engagement hits it again when it walks back', async () => {
  let knockedAt = null
  const f = fixture({
    onAttack: ({ target, attacks }) => { if (attacks.length === 1) { target.position.x = 3.9; knockedAt = attacks[0].at } },
    onSleep: ({ target, time }) => { if (knockedAt != null && time - knockedAt >= 320 && target.position.x > 3) target.position.x = 2.4 }
  })
  const r = await f.melee.engage('70', { critical: false, maxHits: 3, durationMs: 4000 })
  assert.equal(r.code, 'HIT_LIMIT', r.reason)
  assert.equal(r.hitsRequested, 3)
  assert.ok(f.attacks[1].at - f.attacks[0].at >= 320 && f.attacks[1].at - f.attacks[0].at <= 700, String(f.attacks[1].at - f.attacks[0].at))
  assert.equal(f.attacks.every(attack => Math.hypot(2.4 - attack.position.x, 0) <= 3 || attack === f.attacks[0]), true, 'no swing went out while it was out of reach')
})

test('a target that stays out of reach after the hit, or is thrown far, ends the engagement as before', async () => {
  let sent = null, ended = null
  const stays = fixture({ onAttack: ({ target, attacks }) => { target.position.x = 3.9; sent = attacks[0].at }, onSleep: ({ time }) => { ended = time } })
  const a = await stays.melee.engage('70', { critical: false, maxHits: 3, durationMs: 4000 })
  assert.equal(a.outcome, 'out_of_reach'); assert.equal(a.hitsRequested, 1)
  assert.ok(ended - sent >= 600 && ended - sent <= 900, String(ended - sent))
  let farEnded = null, farSent = null
  const far = fixture({ onAttack: ({ target, attacks }) => { target.position.x = 6; farSent = attacks[0].at }, onSleep: ({ time }) => { farEnded = time } })
  const b = await far.melee.engage('70', { critical: false, maxHits: 3, durationMs: 4000 })
  assert.equal(b.outcome, 'out_of_reach'); assert.equal(b.hitsRequested, 1)
  assert.ok(farEnded - farSent <= 200, String(farEnded - farSent))
  // Never in reach at all: no waiting, nothing sent.
  const never = fixture(); never.target.position.x = 3.9
  const c = await never.melee.engage('70', { critical: false, maxHits: 3, durationMs: 4000 })
  assert.equal(c.outcome, 'out_of_reach'); assert.equal(c.hitsRequested, 0); assert.equal(never.attacks.length, 0)
})

// Live 2026-11-20 15:39:21, 15:39:53 and 15:39:58 JST: 「戦闘スライス: mode=melee … code=WEAPON_CHANGED hits=1」
// about 150 ms after the first swing of the slice, three times in one fight with a stone sword. Each hit wears the
// sword, and the server's update of the held stack (its Damage tag) arrived while the next swing was being aimed.
const worn = (networkId, stackId, damage) => ({ ...rawItem(networkId, stackId), extra: { has_nbt: 'true', nbt: { version: 1, nbt: { type: 'compound', name: '', value: { Damage: { type: 'int', value: damage } } } }, can_place_on: [], can_destroy: [] } })
function wearing (change) {
  let starts = 0, changed = false
  const f = fixture({ onSleep: ({ bag }) => { if (starts >= 2 && !changed) { changed = true; change(bag) } } })
  f.bag.set(0, worn(300, 40, 3))
  const start = f.input.start; f.input.start = () => { starts++; return start() }
  return f
}
test('the wear of the sword arriving while the next swing is aimed does not end the burst', async () => {
  const f = wearing(bag => bag.set(0, worn(300, 40, 4)))
  const r = await f.melee.engage('70', { critical: false, maxHits: 3, durationMs: 3000 })
  assert.equal(r.code, 'HIT_LIMIT', r.reason)
  assert.equal(r.hitsRequested, 3)
  assert.equal(f.attacks[1].params.transaction.transaction_data.held_item.extra.nbt.nbt.value.Damage.value, 4, 'the swing is sent with the stack the server holds now')
  for (let i = 1; i < f.attacks.length; i++) assert.ok(f.attacks[i].at - f.attacks[i - 1].at < 300, String(f.attacks[i].at - f.attacks[i - 1].at))
})
test('another item in the hand while a swing is aimed still ends the engagement', async () => {
  const f = wearing(bag => bag.set(0, worn(301, 41, 0)))
  const r = await f.melee.engage('70', { critical: false, maxHits: 3, durationMs: 3000 })
  assert.equal(r.code, 'WEAPON_CHANGED', r.reason)
  assert.equal(f.attacks.length, 1)
})

// Live 2026-12-01 18:40:11 JST: a witch's potion in flight on the aim's line ended the fight after its first hit as
// 「FRIENDLY_IN_PATH」, with nothing friendly within 18 m; the Bot died with the witch one hit from dead.
test('a thing in flight on the aim line is not a friendly actor: the sword still swings', () => {
  for (const type of ['minecraft:splash_potion', 'minecraft:lingering_potion', 'minecraft:snowball', 'minecraft:small_fireball', 'minecraft:thrown_trident', 'minecraft:area_effect_cloud']) {
    const f = fixture()
    f.actors.push({ ...f.target, runtimeId: '71', uniqueId: '-701', kind: 'entity', entityType: type, hostile: false, position: { x: 1.3, y: 65, z: 0.5 } })
    assert.equal(f.melee.preview('70').ready, true, type)
  }
  const cow = fixture()
  cow.actors.push({ ...cow.target, runtimeId: '71', uniqueId: '-701', entityType: 'minecraft:cow', hostile: false, position: { x: 1.3, y: 65, z: 0.5 } })
  assert.equal(cow.melee.preview('70').code, 'FRIENDLY_IN_PATH', 'an animal still is')
})

// Live 2026-12-09 23:49:40-23:49:51 JST: standing in the overworld gate, a magma cube 0.6-2.7 m off was refused
// LOS_BLOCKED four times while it took health 13.3 to 5.5. The portal of the attacker's own body cells is no wall.
test('the nether portal the attacker stands in does not block its melee sight; a portal elsewhere on the line still does', () => {
  const portal = (x, y, z) => ({ known: true, name: 'minecraft:portal', position: { x, y, z }, properties: {}, extra: [], boundingBox: 'empty' })
  const own = fixture()
  own.blocks.set('0,66,0', portal(0, 66, 0)); own.blocks.set('0,65,0', portal(0, 65, 0))
  assert.notEqual(own.melee.preview('70', { critical: false }).code, 'LOS_BLOCKED')
  const beyond = fixture()
  beyond.blocks.set('1,66,0', portal(1, 66, 0)); beyond.blocks.set('1,65,0', portal(1, 65, 0))
  assert.equal(beyond.melee.preview('70', { critical: false }).code, 'LOS_BLOCKED')
})

// Live 2026-12-10 05:54:12 JST: two piglins in a line in the fortress tunnel; the rear one (not yet blamed for a hit)
// was read as friendly, the front one that was hitting the Bot was never struck, death in 3.3 s.
test('a piglin behind the piglin being fought, or a neutral mob that is itself attacking, does not hold the sword', () => {
  const pig = (f, extra = {}) => { f.target.entityType = 'minecraft:piglin'; f.target.hostile = false; f.actors.push({ ...f.target, runtimeId: '71', uniqueId: '-701', position: { x: 1.3, y: 65, z: 0.5 }, ...extra }) }
  const rear = fixture({ missionTarget: e => e.runtimeId === '70' }); pig(rear); rear.actors[0].entityType = 'minecraft:piglin'; rear.actors[0].hostile = false
  assert.equal(rear.melee.preview('70').ready, true, rear.melee.preview('70').code)
  const brute = fixture({ missionTarget: e => e.runtimeId === '70' }); pig(brute, { entityType: 'minecraft:piglin_brute' }); brute.actors[0].entityType = 'minecraft:piglin'; brute.actors[0].hostile = false
  assert.equal(brute.melee.preview('70').ready, true)
  const angry = fixture({ missionTarget: e => e.runtimeId === '71' }); angry.actors.push({ ...angry.target, runtimeId: '71', uniqueId: '-701', entityType: 'minecraft:enderman', hostile: false, position: { x: 1.3, y: 65, z: 0.5 } })
  assert.equal(angry.melee.preview('70').ready, true, 'the enderman hitting the Bot is no friend')
  const cow = fixture({ missionTarget: e => e.runtimeId === '70' }); pig(cow, { entityType: 'minecraft:cow' }); cow.actors[0].entityType = 'minecraft:piglin'; cow.actors[0].hostile = false
  assert.equal(cow.melee.preview('70').code, 'FRIENDLY_IN_PATH', 'an animal behind a piglin still holds the sword')
})

// Live 2026-12-11 00:44:29-00:44:34 JST: two endermen at 0.5 and 0.7 m; the one not being fought was read as friendly
// (FRIENDLY_IN_PATH ×7) and the Bot died in five seconds.
test('a second mob of the target\'s own type on the aim line does not hold the sword', () => {
  const f = fixture({ missionTarget: e => e.runtimeId === '70' })
  f.target.entityType = 'minecraft:enderman'; f.target.hostile = false
  f.actors[0].entityType = 'minecraft:enderman'; f.actors[0].hostile = false
  f.actors.push({ ...f.target, runtimeId: '71', uniqueId: '-701', position: { x: 1.3, y: 65, z: 0.5 } })
  assert.equal(f.melee.preview('70').ready, true, f.melee.preview('70').code)
})

// Live 2027-01-01 09:43 JST: an enderman 1.1 m off and 0.9 below, its one aim point in the floor, was never struck.
test('an enderman whose middle is behind the floor edge is struck at the part that is seen; behind a wall it is not', () => {
  const f = fixture({ missionTarget: e => e.runtimeId === '70' })
  for (const t of [f.target, f.actors[0]]) Object.assign(t, { entityType: 'minecraft:enderman', hostile: false, position: { x: 1.7, y: 64.05, z: 0.5 } })
  const seen = f.melee.preview('70', { critical: false })
  assert.equal(seen.ready, true, seen.code)
  for (const t of [f.target, f.actors[0]]) Object.assign(t, { entityType: 'minecraft:zombie', hostile: true })
  assert.equal(f.melee.preview('70', { critical: false }).code, 'LOS_BLOCKED', 'other mobs keep the one aim point')
  for (const t of [f.target, f.actors[0]]) Object.assign(t, { entityType: 'minecraft:enderman', hostile: false })
  for (const y of [65, 66, 67, 68]) f.blocks.set(`1,${y},0`, { known: true, name: 'minecraft:stone', boundingBox: 'block' })
  assert.equal(f.melee.preview('70', { critical: false }).code, 'LOS_BLOCKED')
})
