'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createWorld } = require('../src/host/world')
const cells = ['air', 'snow_layer', 'short_grass', 'water', 'lava', 'stone']
const point = { x: 0, y: 64, z: 0 }
function worldOf (layers, version = '1.26.70') {
  const registry = {
    blocksByRuntimeId: Object.fromEntries(cells.map((name, stateId) => [stateId, { name, stateId, boundingBox: 'empty' }])),
    blockStates: cells.map(name => ({ name, states: {} })),
    handleStartGame () {}
  }
  const world = createWorld({ version, registry })
  world.applyPacket('start_game', { dimension: 'overworld' })
  const payload = Buffer.from([9, layers.length, 4, ...layers.flatMap(id => [1, id * 2])])
  world.applyPacket('subchunk', { dimension: 0, cache_enabled: false, origin: { x: 0, y: 4, z: 0 },
    entries: [{ dx: 0, dy: 0, dz: 0, result: 'success', payload }] })
  return world
}
const read = world => world.getBlock(point.x, point.y, point.z)
const verify = (world, raw, layer = raw.extra?.[0], at = point, version = '1.26.70') =>
  world.isDecodedSnowDecoration(raw, layer, at, version) === true

test('decoded snow decoration evidence binds the position, state, instance and revision', () => {
  const world = worldOf([1, 2])
  const raw = read(world)
  assert.equal(verify(world, raw), true)
  assert.equal(verify(worldOf([1, 2]), raw), false)
  assert.equal(verify(world, raw, { ...raw.extra[0] }), false)
  assert.equal(verify(world, raw, raw.extra[0], { ...point, x: 1 }), false)
  assert.equal(verify(world, raw, raw.extra[0], point, '1.26.60'), false)
  assert.equal(verify(world, { ...raw, properties: {} }), false)
  world.applyPacket('update_block', { position: point, layer: 1, block_runtime_id: 3 })
  assert.equal(verify(world, raw), false)
  assert.equal(verify(world, read(world)), false)
})

test('other versions, liquids, unrelated shapes and unknown palette entries do not acquire evidence', () => {
  for (const layers of [[1, 3], [1, 4], [1, 5], [5, 2], [1, 19]]) {
    const world = worldOf(layers)
    assert.equal(verify(world, read(world)), false)
  }
  const otherVersion = worldOf([1, 2], '1.26.60')
  assert.equal(verify(otherVersion, read(otherVersion)), false)
  assert.equal(read(worldOf([1, 19])).known, false)
})

function realWorld () {
  const registry = require('prismarine-registry')('bedrock_1.26.70')
  const world = createWorld({ version: '1.26.70', registry })
  world.applyPacket('start_game', { dimension: 'overworld', block_network_ids_are_hashes: true })
  const lookup = (name, condition = () => true) => Number(Object.entries(registry.blocksByRuntimeId).find(([, row]) => {
    const state = registry.blockStates[row.stateId]
    return state?.name.replace(/^minecraft:/, '') === name && condition(state.states ?? {})
  })?.[0])
  const snow = height => lookup('snow_layer', props => props.height?.value === height && props.covered_bit?.value === 0)
  for (const y of [3, 4]) {
    world.applyPacket('subchunk', { dimension: 0, cache_enabled: false, origin: { x: 0, y, z: 0 },
      entries: [{ dx: 0, dy: 0, dz: 0, result: 'success_all_air' }] })
  }
  const put = (at, id, layer = 0) => {
    assert.equal(Number.isInteger(id), true)
    world.applyPacket('update_block', { position: at, layer, block_runtime_id: id })
  }
  const physics = reader => require('../src/movement/physics').createPhysics({ world: reader, registry, version: '1.26.70' })
  const from = (motion, x, y, z) => motion.fromServer({ position: { x, y: y + 1.62, z }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  const nav = motion => require('../src/movement/navigation').createNavigator({ world, physics: motion, version: '1.26.70' })
  return { world, put, lookup, snow, physics, from, nav }
}

test('pinned registry and hashed decoder preserve real snow collision and a full-width landing', () => {
  const { world, put, lookup, snow, physics, from, nav } = realWorld()
  const at = { x: 1, y: 64, z: 1 }, motion = physics(world)
  put(at, snow(4))
  const standalone = motion.blockAt(at).shapes
  assert.deepEqual(standalone, [[0, 0, 0, 1, 0.5, 1]])
  const grass = lookup('short_grass')
  assert.equal(grass >>> 0, 2827903781)
  put(at, grass, 1)
  assert.deepEqual(motion.blockAt(at).shapes, standalone)
  assert.equal(nav(motion).verifyOrigin(from(motion, 1.5, 64.5, 1.5)), true)

  const stale = world.getBlock(at.x, at.y, at.z)
  put(at, lookup('water'), 1)
  assert.throws(() => physics({ ...world, getBlock: () => stale }).blockAt(at), /secondary collision/)
  assert.throws(() => motion.blockAt(at), /secondary collision/)
  put(at, lookup('lava'), 1)
  assert.throws(() => motion.blockAt(at), /secondary collision/)
  put(at, 0x77777777, 1)
  assert.throws(() => motion.blockAt(at), /Unknown terrain/)
})

test('thin edge support does not become a verified origin even with decoded decoration', () => {
  const { world, put, lookup, snow, physics, from, nav } = realWorld()
  put({ x: 1, y: 64, z: 0 }, snow(4))
  put({ x: 1, y: 64, z: 0 }, lookup('short_grass'), 1)
  for (const x of [0, 1]) put({ x, y: 64, z: 1 }, snow(3))
  const motion = physics(world), route = nav(motion)
  const current = from(motion, 0.7111, 64.625, 0.95), edge = from(motion, 0.7111, 64.5, 0.95)
  assert.equal(current.onGround, false)
  assert.equal(route.verifyOrigin(current), false)
  assert.equal(route.verifyOrigin(edge), false)
  assert.equal(route.verifyOrigin(edge, { stablePartialOrigin: true }), false)
})

test('ordinary bounded plans cannot prove a neighboring wide landing from the unsupported start', () => {
  const { world, put, lookup, snow, physics, from } = realWorld()
  put({ x: 0, y: 63, z: 0 }, snow(3))
  for (const [x,z] of [[0,1],[1,0],[1,1]]) put({ x, y: 63, z }, lookup('grass_block'))
  put({ x: 1, y: 64, z: 0 }, snow(4))
  put({ x: 1, y: 64, z: 0 }, lookup('short_grass'), 1)
  for (const x of [0,1]) put({ x, y: 64, z: 1 }, snow(3))
  const known = { ...world, getBlock (x,y,z) {
    return [0,1].includes(x) && [0,1].includes(z) && y >= 63 && y <= 66
      ? world.getBlock(x,y,z) : { known: false, reason: 'outside-fixture' }
  } }
  const motion = physics(known)
  const route = require('../src/movement/navigation').createNavigator({ world: known, physics: motion, version: '1.26.70' })
  const current = from(motion, 0.7111, 64.625, 0.95)
  for (const target of [{x:1.5,y:64.5,z:0.5},{x:0.5,y:64.375,z:1.5},{x:1.5,y:64.375,z:1.5},{x:0.5,y:63.375,z:0.5}]) {
    const out = route.plan(current, target, { maxDistance: 2, maxExpanded: 64, exactGoal: true, stablePartialOrigin: true })
    assert.equal(out.ready, false)
  }
  assert.equal(route.verifyOrigin(current), false)
  let neutral = current
  try {
    for (let tick = 0; tick < 12; tick++) neutral = motion.step(neutral, {})
  } catch (error) { assert.match(error.message, /Unknown terrain/) }
  assert.equal(route.verifyOrigin(neutral), false)
})
