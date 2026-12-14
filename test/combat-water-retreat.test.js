'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { performance } = require('node:perf_hooks')
const { combatRetreatRuntime } = require('./helpers/combat-retreat-runtime')
const { createNavigator } = require('../src/movement/navigation')
const capture = require('./fixtures/navigation-water-float254.json')

function captured () {
  const blocks = new Map(capture.blocks.map(block => [`${block.position.x},${block.position.y},${block.position.z}`, block]))
  const world = { revision: () => blocks.size, getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? { known: false } }
  const state = structuredClone(capture.state)
  const target = { runtimeId: '60', uniqueId: '-600', entityType: 'minecraft:creeper', kind: 'mob', hostile: true, alive: true, positionKnown: true, dimension: 'overworld', position: { x: state.position.x - 5.5, y: 63, z: state.position.z } }
  return { state, world, target, blocks }
}

test('combat immediately replaces idle protection and sends a real native shore-to-water retreat over captured terrain', async t => {
  const input = captured(), f = combatRetreatRuntime(t, input)
  const dry = createNavigator({ world: input.world, allowWater: false })
  assert.equal(dry.plan(dry.physics.fromServer(input.state), capture.target, { maxDistance: 2, maxExpanded: 64, exactGoal: true }).ready, false)
  assert.equal(f.navigator.plan(f.navigator.physics.fromServer(input.state), capture.target, { maxDistance: 2, maxExpanded: 64, exactGoal: true }).ready, true)
  const context = await f.acquire(), started = performance.now()
  let planningMs
  f.beforeStart(() => { planningMs = performance.now() - started })
  const result = await f.retreat(context)
  assert.equal(result.accepted, true, JSON.stringify(result))
  assert.equal(result.serverConfirmed, false, 'queued physics is never a server arrival')
  assert.equal(f.starts.length, 1)
  assert.equal(f.starts[0].options.allowWater, true)
  assert.equal(f.previews[0].allowWater, true, 'known shore water is tried before exhausting dry routes')
  assert.ok(f.packets.length > 3)
  assert.ok(f.packets.every(({ packet }) => packet.position.x >= input.state.position.x - 1e-4))
  assert.ok(f.state().position.x > input.state.position.x + 0.15)
  assert.equal(f.errors.length, 0)
  t.diagnostic(`capture wall time through first proven start: ${planningMs.toFixed(1)} ms; native frames: ${f.packets.length}`)
})

function pond ({ bank = false } = {}) {
  const state = { phase: 'spawned', profile: 'test', realm: { id: '1' }, connectionId: 'test', startedAt: new Date().toISOString(), runtimeEntityId: '1', dimension: 'overworld', gameMode: 'survival', health: 20,
    position: { x: 0.5, y: 64.2, z: 0.5 }, positionSource: 'server_move', positionUpdatedAt: Date.now(), rotation: { yaw: -90, pitch: 0 }, physicsState: { velocity: { x: 0, y: 0, z: 0 }, onGround: false, isInWater: true, isInLava: false } }
  const world = { revision: () => 1, getBlock(x, y, z) {
    if (Math.abs(x) > 9 || Math.abs(z) > 6 || y < 58 || y > 68) return { known: false }
    const solid = y < 60 || bank && x >= 1 && y < 63
    const water = !solid && y < 63
    return { known: true, name: solid ? 'minecraft:stone' : water ? 'minecraft:water' : 'minecraft:air', boundingBox: solid ? 'block' : 'empty', position: { x, y, z }, properties: water ? { liquid_depth: 0 } : {}, extra: [] }
  } }
  const target = { runtimeId: '60', uniqueId: '-600', entityType: 'minecraft:creeper', kind: 'mob', hostile: true, alive: true, positionKnown: true, dimension: 'overworld', position: { x: -5, y: 63, z: .5 } }
  return { state, world, target }
}

for (const bank of [false, true]) test(`combat retreat starts in water and reaches a native ${bank ? 'bank' : 'surface'} prediction`, async t => {
  const input = pond({ bank }), f = combatRetreatRuntime(t, input), context = await f.acquire()
  const result = await f.retreat(context)
  assert.equal(result.accepted, true, JSON.stringify(result))
  assert.equal(result.serverConfirmed, false)
  assert.equal(f.starts.length, 1)
  assert.equal(f.starts[0].options.allowWater, true)
  assert.ok(f.state().position.x > input.state.position.x + .15)
  if (bank) assert.equal(f.state().predicted.physicsState.onGround, true)
  else assert.equal(f.state().predicted.physicsState.isInWater, true)
})

for (const change of ['unknown', 'actor', 'owner']) test(`a ${change} change after the water plan refuses the first native input`, async t => {
  const input = captured(), f = combatRetreatRuntime(t, input), context = await f.acquire()
  f.beforeStart(() => {
    if (change === 'unknown') input.blocks.clear()
    if (change === 'actor') f.actor.position.x = input.state.position.x + 0.4
    if (change === 'owner') f.rt.userBehaviorLease = { kind: 'combat', claimId: 'replacement', token: {}, generation: f.rt.generationStream, ready: true }
  })
  await assert.rejects(f.retreat(context))
  assert.equal(f.packets.length, 0)
})

test('a real water retreat prepared at the 250ms candidate deadline is refused before activation', async t => {
  const f = combatRetreatRuntime(t, captured()), context = await f.acquire()
  let ready = false
  f.afterPreview(route => { ready = route.ready === true; f.advancePlanning(250) })
  await assert.rejects(f.retreat(context), { code: 'COMBAT_ROUTE_BUDGET' })
  assert.equal(ready, true, 'budget exhaustion follows a real successful native preview')
  assert.equal(f.starts.length, 0)
  assert.equal(f.packets.length, 0)
})

function dryPack (t, gap, otherX) {
  const input = pond()
  input.state.position.y = 64.62
  Object.assign(input.state.physicsState, { onGround: true, isInWater: false })
  input.world.getBlock = (x, y, z) => ({ known: true, name: y < 63 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y < 63 ? 'block' : 'empty', position: { x, y, z }, properties: {}, extra: [] })
  Object.assign(input.target, { entityType: 'minecraft:polar_bear', hostile: false })
  input.target.position.x = 0.5 - gap
  const f = combatRetreatRuntime(t, input)
  const other = { ...f.actor, runtimeId: '61', uniqueId: '-601', position: { ...f.actor.position, x: otherX } }
  f.rt.host.entities.snapshot = () => [f.actor, other]
  f.rt.userBehaviors.provokedBy = (_, actor) => actor.uniqueId === f.actor.uniqueId
  f.changeState({ health: 6.92, playerPlay: true })
  return { f, other }
}

test('close blocked pack: dry retreat moves out of contact, not a false arrival at the normal approach cutoff', async t => {
  const { f } = dryPack(t, 1.7, -3.5)
  const result = await f.retreatPack(await f.acquire())
  assert.equal(result.accepted, true)
  assert.equal(result.serverConfirmed, false)
  assert.ok(f.packets.length > 3)
  assert.ok(f.state().position.x > 1.5)
  assert.equal(f.errors.length, 0)
})

test('close blocked pack: another body behind the Bot rules out every retreat candidate', async t => {
  const { f } = dryPack(t, 2.1, 4.5)
  const result = await f.retreatPack(await f.acquire())
  assert.equal(result.ready, false)
  assert.equal(f.starts.length, 0)
  assert.equal(f.packets.length, 0)
})

test('close blocked pack: a companion arriving from behind after preview stops input before the first frame', async t => {
  const { f, other } = dryPack(t, 2.1, -3.5)
  f.beforeStart(() => { other.position.x = 4.5 })
  await assert.rejects(f.retreatPack(await f.acquire()))
  assert.equal(f.packets.length, 0)
})
