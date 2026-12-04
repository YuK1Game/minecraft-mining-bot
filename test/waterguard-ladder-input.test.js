'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createSerializer, createDeserializer } = require('bedrock-protocol/src/transforms/serializer')
const { createState } = require('../src/host/state')
const { createPhysics } = require('../src/movement/physics')
const { createInput } = require('../src/movement/input')
const { createLadderRuntime } = require('../src/runtime/ladder-runtime')
const { accessLayout } = require('../src/modes/house/waterguard-access')
const { waterguardWorld, received } = require('./helpers/waterguard-world')
const model = require('../src/modes/house/waterguard-blueprint')

// The real wire/input/reducer path is exercised against an in-process peer.
// This verifies the controller contract, not live Bedrock Realm acceptance.
function fixture (t, { rotation = 0, receipts = true, closeAt = null, construction = false, shaftGround = false, startAt = null } = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const f = waterguardWorld({ rotation }), layout = accessLayout(f.origin), packets = [], errors = []
  f.setOpen(layout.hatch, true)
  if (construction) for (const step of f.steps) for (const cell of step.expectedCells) {
    if (cell.local.y >= 5 && !(cell.local.x === 14 && cell.local.y === 5 && cell.local.z === 9 || cell.local.x === 15 && cell.local.y === 5 && cell.local.z === 9)) f.set(cell.position, received('air'))
  }
  let clock = 1000, owner = 'idle', prediction = null, ladder
  const host = createState('test', () => new Date(clock).toISOString())
  const startFeet = startAt ? startAt(layout) : shaftGround ? { x: layout.column.x + 0.5, y: f.origin.y + 1, z: layout.column.z + 0.5 } : layout.bottom
  const start = { current_tick: 100n, player_gamemode: 'survival', world_gamemode: 'survival', server_authoritative_block_breaking: true, runtime_entity_id: 1n, dimension: 0, player_position: { ...startFeet, y: startFeet.y + 1.62 }, rotation: { x: 0, z: 0 } }
  host.applyPacket('start_game', start)
  Object.assign(host.state, { phase: 'spawned', realm: { id: 'realm' }, connectionId: 'connection', health: 20, lifecycle: { deathId: 1 } })
  host.applyPacket('move_player', { runtime_id: 1n, position: start.player_position, pitch: 0, yaw: 0 })
  const state = () => { const raw = host.snapshot(); return { ...raw, rawServerPosition: raw.position, rawServerPositionUpdatedAt: raw.positionUpdatedAt, ...(prediction ? { position: prediction.position, positionSource: 'client_prediction', predicted: prediction } : {}) } }
  const physics = createPhysics({ world: { getBlock: f.getBlock } }), peerPhysics = createPhysics({ world: { getBlock: f.getBlock } })
  let peer = peerPhysics.fromServer(host.snapshot())
  const encoder = createSerializer('1.26.60'), decoder = createDeserializer('1.26.60')
  const client = { queue (name, packet) {
    assert.equal(name, 'player_auth_input')
    const decoded = decoder.parsePacketBuffer(encoder.createPacketBuffer({ name, params: packet })).data.params, flags = new Set(decoded.input_data)
    const controls = { forward: flags.has('up'), back: flags.has('down'), left: flags.has('left'), right: flags.has('right'), jump: flags.has('jumping'), sneak: flags.has('sneaking'), sprint: flags.has('sprinting') }
    peer = peerPhysics.step({ ...peer, yaw: decoded.yaw, pitch: decoded.pitch }, controls)
    packets.push(decoded)
    if (receipts) host.applyPacket('move_player', { runtime_id: 1n, position: peerPhysics.toServerPosition(peer), pitch: decoded.pitch, yaw: decoded.yaw })
    return { tick: packet.tick }
  } }
  const stream = createInput({ client, getState: state, version: '1.26.60', startGame: start, startGameReceivedAt: 1000, clock: () => clock, frameProvider: frame => ladder.frame(frame), onQueuedFrame: frame => ladder.onQueuedFrame(frame), onError: error => errors.push(error.message) })
  const input = { ...stream, stop: () => { stream.stop(false); owner = 'idle' } }
  const sleep = async () => { clock += 50; if (closeAt !== null && packets.length >= closeAt) f.setOpen(layout.hatch, false); t.mock.timers.tick(50); await Promise.resolve() }
  ladder = createLadderRuntime({ getState: state, getBlock: f.getBlock, getPhysics: () => physics, getInput: () => input, currentGeneration: () => true, requireIdle: () => { assert.equal(owner, 'idle') }, canAcquire: () => owner === 'idle', taskOwnsInput: () => owner === 'task', setTaskOwner: () => { owner = 'task' }, guard: () => true, now: () => clock, sleep, timeoutMs: 15000, onPrediction: p => { prediction = p } })
  t.after(() => stream.stop(false))
  const move = to => { const live = state().position; return ladder.move({ column: layout.column, from: { ...live, y: live.y - 1.62 }, to }) }
  return { f, layout, packets, errors, move, get peer () { return peer }, get owner () { return owner } }
}

for (const rotation of [0, 90, 180, 270]) test(`real Input climbs through the ${rotation}° roof hatch and returns to the wet upper floor`, async t => {
  const f = fixture(t, { rotation })
  for (const to of [f.layout.roof, f.layout.bottom]) {
    const result = await f.move(to)
    assert.equal(result.status, 'completed', JSON.stringify({ result, peer: f.peer.position, errors: f.errors }))
    assert.equal(result.serverConfirmed, true)
    assert.equal(result.positionEvidence.kind, 'server_position')
    assert.equal(f.peer.onGround, true)
    assert.ok(Math.abs(f.peer.position.y - to.y) < 0.04)
    assert.equal(f.owner, 'idle')
  }
  assert.ok(f.packets.some(p => p.input_data.includes('sneaking')))
  assert.equal(f.errors.length, 0)
})

test('closing the roof hatch during a climb aborts before unverified passage', async t => {
  const f = fixture(t, { closeAt: 8 }), result = await f.move(f.layout.roof)
  assert.equal(result.serverConfirmed, false)
  assert.equal(result.reason, 'LADDER_CONTINUITY_CHANGED')
  assert.equal(f.owner, 'idle')
})

test('predicted roof arrival with no new server pose never completes the climb', async t => {
  const f = fixture(t, { receipts: false }), result = await f.move(f.layout.roof)
  assert.equal(result.serverConfirmed, false)
  assert.notEqual(result.status, 'completed')
  assert.equal(f.owner, 'idle')
})

test('the unfinished roof is built from a received collar landing before the hatch and deck exist', async t => {
  const f = fixture(t, { construction: true }), cell = model.transform([14, 5, 8], f.f.origin), collar = { ...cell, x: cell.x + 0.5, z: cell.z + 0.5 }
  for (const to of [collar, f.layout.bottom]) {
    const result = await f.move(to)
    assert.equal(result.status, 'completed', JSON.stringify({ result, peer: f.peer.position, errors: f.errors }))
    assert.equal(result.serverConfirmed, true)
  }
  assert.equal(f.owner, 'idle')
})

test('the ground shaft with a direct hatch sight line is a confirmed start and return landing', async t => {
  const f = fixture(t, { shaftGround: true }), ground = { x: f.layout.column.x + 0.5, y: f.f.origin.y + 1, z: f.layout.column.z + 0.5 }
  for (const to of [f.layout.roof, ground]) {
    const result = await f.move(to)
    assert.equal(result.status, 'completed', JSON.stringify({ result, peer: f.peer.position, errors: f.errors }))
    assert.equal(result.serverConfirmed, true)
    assert.equal(f.peer.onGround, true)
  }
})

// Live 2026-12-03 06:24-07:00 JST: in the open hatch's cell, 0.0175 east of the column's centre, the body's edge lay
// 0.005 over the ladder panel below and stood on its top; the descent's neutral frames never fell and every move ended
// LADDER_NO_PROGRESS for half an hour at (15339.5175, 84, 11514.4191).
test('standing on the ladder panel top in the hatch cell, the descent steps off it and goes down', async t => {
  const f = fixture(t, { startAt: layout => ({ x: layout.hatch.position.x + 0.5175, y: layout.hatch.position.y, z: layout.hatch.position.z + 0.4191 }) })
  const result = await f.move(f.layout.bottom)
  assert.equal(result.status, 'completed', JSON.stringify({ result, peer: f.peer.position, errors: f.errors }))
})

// Live 2026-12-04 19:49-20:00 JST: on the top roof ladder rung (origin.y + 5, eye y = 84.62), idle-ladder-hold sent
// start_sneaking; ladder descent then sent [] without stop_sneaking, so Bedrock kept the player sneaking on the rung
// and every descent failed LADDER_POSITION_UNCONFIRMED at shaftGround.
for (const [label, idleTicks, initialServerSneaking] of [
  ['after idle-ladder-hold sent start_sneaking on the top rung', 3, false],
  ['immediately after a hot reload while the server still holds sneak', 0, true]
]) test(`roof ladder descent releases Bedrock edge-triggered sneak (${label})`, async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { idleFrameControls } = require('../src/movement/idle-ladder-hold')
  const f = waterguardWorld({ rotation: 0 }), layout = accessLayout(f.origin), packets = [], errors = []
  f.setOpen(layout.hatch, true)
  const topRung = { x: layout.column.x + 0.5, y: f.origin.y + 5, z: layout.column.z + 0.5 }
  const shaftGround = { x: layout.column.x + 0.5, y: f.origin.y + 1, z: layout.column.z + 0.5 }
  let clock = 1000, owner = 'idle', prediction = null, ladder, serverSneaking = initialServerSneaking
  const host = createState('test', () => new Date(clock).toISOString())
  const start = { current_tick: 100n, player_gamemode: 'survival', world_gamemode: 'survival', server_authoritative_block_breaking: true, runtime_entity_id: 1n, dimension: 0, player_position: { ...topRung, y: topRung.y + 1.62 }, rotation: { x: 0, z: 0 } }
  host.applyPacket('start_game', start)
  Object.assign(host.state, { phase: 'spawned', realm: { id: 'realm' }, connectionId: 'connection', health: 20, lifecycle: { deathId: 1 } })
  host.applyPacket('move_player', { runtime_id: 1n, position: start.player_position, pitch: 0, yaw: 0 })
  const state = () => { const raw = host.snapshot(); return { ...raw, rawServerPosition: raw.position, rawServerPositionUpdatedAt: raw.positionUpdatedAt, ...(prediction ? { position: prediction.position, positionSource: 'client_prediction', predicted: prediction } : {}) } }
  const physics = createPhysics({ world: { getBlock: f.getBlock } }), peerPhysics = createPhysics({ world: { getBlock: f.getBlock } })
  let peer = peerPhysics.fromServer(host.snapshot()), idlePhysics = physics.fromServer(host.snapshot())
  const encoder = createSerializer('1.26.60'), decoder = createDeserializer('1.26.60')
  const client = { queue (name, packet) {
    assert.equal(name, 'player_auth_input')
    const decoded = decoder.parsePacketBuffer(encoder.createPacketBuffer({ name, params: packet })).data.params, flags = new Set(decoded.input_data)
    if (flags.has('start_sneaking')) serverSneaking = true
    if (flags.has('stop_sneaking')) serverSneaking = false
    const controls = { forward: flags.has('up'), back: flags.has('down'), left: flags.has('left'), right: flags.has('right'), jump: flags.has('jumping'), sneak: serverSneaking, sprint: flags.has('sprinting') }
    peer = peerPhysics.step({ ...peer, yaw: decoded.yaw, pitch: decoded.pitch }, controls)
    packets.push(decoded)
    host.applyPacket('move_player', { runtime_id: 1n, position: peerPhysics.toServerPosition(peer), pitch: decoded.pitch, yaw: decoded.yaw })
    return { tick: packet.tick }
  } }
  const idleFrame = ({ rotation }) => {
    const { controls, inputFlags } = idleFrameControls(idlePhysics, { getBlock: f.getBlock }, false)
    idlePhysics = physics.step({ ...idlePhysics, yaw: rotation.yaw, pitch: rotation.pitch }, controls)
    const position = physics.toServerPosition(idlePhysics), predicted = structuredClone(idlePhysics)
    return { position, delta: predicted.velocity, physicsState: predicted, predictedState: predicted, controls, inputFlags, commitPrediction: () => { prediction = { position, feetPosition: predicted.position, velocity: predicted.velocity, onGround: predicted.onGround, physicsState: predicted, source: 'client_prediction', serverConfirmed: false } } }
  }
  const stream = createInput({ client, getState: state, version: '1.26.60', startGame: start, startGameReceivedAt: 1000, clock: () => clock, frameProvider: frame => ladder.frame(frame) ?? idleFrame(frame), onQueuedFrame: frame => ladder.onQueuedFrame(frame), onError: error => errors.push(error.message) })
  const input = { ...stream, stop: () => { owner = 'idle'; stream.release() } }
  const sleep = async () => { clock += 50; t.mock.timers.tick(50); await Promise.resolve() }
  ladder = createLadderRuntime({ getState: state, getBlock: f.getBlock, getPhysics: () => physics, getInput: () => input, currentGeneration: () => true, requireIdle: () => { assert.equal(owner, 'idle') }, canAcquire: () => owner === 'idle', taskOwnsInput: () => owner === 'task', setTaskOwner: () => { owner = 'task' }, guard: () => true, now: () => clock, sleep, timeoutMs: 15000, onPrediction: p => { prediction = p } })
  t.after(() => stream.stop(false))
  if (idleTicks > 0) {
    stream.start()
    for (let i = 0; i < idleTicks; i++) await sleep()
    assert.equal(serverSneaking, true, 'idle-ladder-hold keeps the server player sneaking on the top rung')
    assert.ok(Math.abs(peer.position.y - topRung.y) < 0.05)
  }
  const beforeDescent = packets.length
  const live = state().position
  const result = await ladder.move({ column: layout.column, from: { ...live, y: live.y - 1.62 }, to: shaftGround })
  assert.equal(result.status, 'completed', JSON.stringify({ result, peer: peer.position, serverSneaking, errors }))
  assert.equal(result.serverConfirmed, true)
  assert.equal(serverSneaking, false)
  assert.equal(peer.onGround, true)
  assert.ok(Math.abs(peer.position.y - shaftGround.y) < 0.04)
  assert.ok(packets.slice(beforeDescent)[0]?.input_data.includes('stop_sneaking'), 'first descent packet releases server sneak')
  assert.equal(errors.length, 0)
})
