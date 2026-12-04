'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createPhysics } = require('../src/movement/physics')
const { createNavigator } = require('../src/movement/navigation')

function block (name, properties = {}) { return { known: true, name: `minecraft:${name}`, properties, extra: [] } }
function initial (physics, { x = 0.5, y = 65, z = 0.5, yaw = -90 } = {}) {
  return physics.fromServer({ position: { x, y: y + 1.62, z }, rotation: { pitch: 0, yaw }, gameMode: 'survival' })
}
function flatWorld (override = () => null) {
  return { getBlock: (x, y, z) => override(x, y, z) ?? block(y < 65 ? 'stone' : 'air') }
}
function run (physics, state, control, ticks) {
  for (let i = 0; i < ticks; i++) state = physics.step(state, typeof control === 'function' ? control(i) : control)
  return state
}

test('one-tick prediction is deterministic, preserves inputs, and converts feet/eye and Bedrock yaw correctly', () => {
  const physics = createPhysics({ world: flatWorld() })
  const state = initial(physics)
  const before = structuredClone(state)
  const next = physics.step(state, { forward: true })
  assert.deepEqual(state, before)
  assert.deepEqual(physics.step(state, { forward: true }), next)
  assert.ok(next.position.x > state.position.x)
  assert.ok(Math.abs(next.position.z - state.position.z) < 1e-8)
  assert.equal(next.onGround, true)
  assert.deepEqual(physics.toServerPosition(state), { x: 0.5, y: 66.62, z: 0.5 })
  assert.equal(physics.capabilities.serverAcceptanceVerified, false)
})

test('exact network properties select distinct slab and stair collision shapes; incomplete state never defaults silently', () => {
  let current = block('oak_slab', { 'minecraft:vertical_half': 'bottom' })
  const physics = createPhysics({ world: { getBlock: () => current } })
  assert.deepEqual(physics.blockAt({ x: 0, y: 65, z: 0 }).shapes, [[0, 0, 0, 1, 0.5, 1]])
  current = block('oak_slab', { 'minecraft:vertical_half': 'top' })
  assert.deepEqual(physics.blockAt({ x: 0, y: 65, z: 0 }).shapes, [[0, 0.5, 0, 1, 1, 1]])
  current = block('oak_slab')
  assert.throws(() => physics.blockAt({ x: 0, y: 65, z: 0 }), /incomplete block state/)
  current = { known: false, reason: 'not received' }
  assert.throws(() => physics.blockAt({ x: 0, y: 65, z: 0 }), /Unknown terrain/)
  current = block('does_not_exist')
  assert.throws(() => physics.blockAt({ x: 0, y: 65, z: 0 }), /incomplete block state/)
})

test('walking collides with a full-height wall instead of phasing; slab contact uses half-block geometry', () => {
  const physics = createPhysics({ world: flatWorld((x, y) => x === 2 && y >= 65 && y < 67 ? block('stone') : null) })
  const stopped = run(physics, initial(physics), { forward: true }, 45)
  assert.ok(stopped.position.x <= 1.700001)
  assert.equal(stopped.isCollidedHorizontally, true)
  assert.ok(Math.abs(stopped.position.y - 65) < 1e-6)
  const slabPhysics = createPhysics({ world: flatWorld((x, y) => x >= 1 && x <= 4 && y === 65 ? block('oak_slab', { 'minecraft:vertical_half': 'bottom' }) : null) })
  const stepped = run(slabPhysics, initial(slabPhysics), { forward: true }, 24)
  assert.ok(stepped.position.x > 1.3)
  assert.ok(Math.abs(stepped.position.y - 65.5) < 1e-6)
})

test('jump rises about 1.25 blocks, clears a one-block obstacle, and returns to solid ground', () => {
  const physics = createPhysics({ world: flatWorld() })
  let state = initial(physics)
  let maximumY = state.position.y
  for (let i = 0; i < 30; i++) {
    state = physics.step(state, { jump: i === 0 })
    maximumY = Math.max(maximumY, state.position.y)
  }
  assert.ok(maximumY > 66.1 && maximumY < 66.4)
  assert.ok(Math.abs(state.position.y - 65) < 1e-6)
  assert.equal(state.onGround, true)
  const obstacle = createPhysics({ world: flatWorld((x, y) => x === 1 && y === 65 ? block('stone') : null) })
  const crossed = run(obstacle, initial(obstacle), i => ({ forward: true, jump: i === 0 }), 35)
  assert.ok(crossed.position.x > 2)
  assert.ok(Math.abs(crossed.position.y - 65) < 1e-6)
})

test('water is disabled by default; explicit experimental water model sinks or rises without claiming live validation', () => {
  const ocean = { getBlock: (x, y) => block(y < 60 ? 'stone' : y < 75 ? 'water' : 'air', y >= 60 && y < 75 ? { liquid_depth: 0 } : {}) }
  const disabled = createPhysics({ world: ocean })
  assert.throws(() => initial(disabled), /Water prediction/)
  const physics = createPhysics({ world: ocean, allowWater: true })
  const state = initial(physics, { y: 65 })
  const sunk = run(physics, state, {}, 15)
  const risen = run(physics, state, { forward: true, jump: true }, 15)
  assert.equal(sunk.isInWater, true)
  assert.ok(sunk.position.y < state.position.y)
  assert.ok(risen.position.y > state.position.y)
  assert.ok(risen.position.x > state.position.x)
  assert.equal(physics.capabilities.water, 'experimental-basic-buoyancy-unverified')
  assert.equal(physics.capabilities.fastSwimmingPose, false)
})

test('unknown collision shapes, solid waterlogging and unsupported poses fail safely', () => {
  const registry = require('prismarine-registry')('bedrock_1.26.60')
  const withoutStoneShapes = { ...registry, blockCollisionShapes: { ...registry.blockCollisionShapes, blocks: { ...registry.blockCollisionShapes.blocks, stone: undefined } } }
  const missing = createPhysics({ world: flatWorld(), registry: withoutStoneShapes })
  assert.throws(() => initial(missing), /Unknown collision shape/)
  const wet = createPhysics({ world: { getBlock: () => ({ ...block('stone'), extra: [block('water', { liquid_depth: 0 })] }) }, allowWater: true })
  assert.throws(() => wet.blockAt({ x: 0, y: 0, z: 0 }), /Waterlogged/)
  const physics = createPhysics({ world: flatWorld() })
  const state = initial(physics)
  assert.throws(() => physics.step({ ...state, flying: true }), /Unsupported movement pose/)
  assert.throws(() => physics.step(state, { teleport: true }), /Unsupported control/)
  assert.throws(() => physics.step({ ...state, position: { x: NaN, y: 65, z: 0 } }), /finite/)
})

test('working prediction preserves airborne velocity and flags across reconstruction without changing raw observations', () => {
  const physics = createPhysics({ world: flatWorld() })
  const seed = { ...initial(physics), position: { x: 0.6, y: 65.478686, z: 0.5 }, velocity: { x: 0.02, y: -0.23, z: 0 }, onGround: false, jumpTicks: 7, controls: { jump: false, forward: true }, yaw: -45 }
  const position = physics.toServerPosition(seed)
  const snapshot = { position, positionSource: 'client_prediction', rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival', predicted: { position, physicsState: seed } }
  const resumed = physics.fromServer(snapshot)
  assert.deepEqual(resumed.velocity, seed.velocity)
  assert.equal(resumed.velocitySource, 'client_prediction')
  assert.equal(resumed.onGround, false)
  assert.equal(resumed.jumpTicks, 7)
  assert.equal(resumed.controls.forward, true)
  assert.equal(resumed.yaw, -45)
  const raw = physics.fromServer({ ...snapshot, positionSource: 'correct_player_move_prediction' })
  assert.equal(raw.velocitySource, 'model-initialized')
  assert.equal(raw.velocity.y, 0)
  const corrected = physics.fromServer(snapshot, { velocity: { x: 0, y: -0.1, z: 0 }, onGround: false })
  assert.equal(corrected.velocitySource, 'supplied')
  assert.equal(corrected.jumpTicks, 0)
})

test('float32 standing height is recognized and mismatched full prediction state is refused', () => {
  const physics = createPhysics({ world: flatWorld() })
  const standing = initial(physics, { y: 65.00001037597656 })
  assert.equal(standing.onGround, true)
  const position = { x: 0.5, y: 66.62, z: 0.5 }
  assert.throws(() => physics.fromServer({ position, positionSource: 'client_prediction', gameMode: 'survival', predicted: { position, physicsState: { ...standing, position: { x: 50, y: 65, z: 0.5 } } } }), /metadata does not match/)
})

test('a float32 pose above known river water falls into contact and rises with ordinary held jump without snapping', () => {
  const world = { getBlock: (x, y) => block(y < 60 ? 'stone' : y <= 62 ? 'water' : 'air', y >= 60 && y <= 62 ? { liquid_depth: 0 } : {}) }
  const physics = createPhysics({ world, allowWater: true })
  const eye = { x: 8.50558, y: 64.91255, z: -1.96432 }
  const state = physics.fromServer({ position: eye, gameMode: 'survival' })
  const original = structuredClone(state)
  const surface = physics.waterSurface(state.position)
  assert.equal(surface.surfaceY, 63)
  assert.equal(surface.waterY, 62)
  assert.equal(surface.aboveSurface, true)
  assert.ok(Math.abs(state.position.y - 63.29255) < 1e-10)
  assert.equal(state.onGround, false)
  assert.equal(state.isInWater, false)
  let predicted = state
  let minimum = state.position.y
  let wet = false
  for (let index = 0; index < 100; index++) {
    predicted = physics.step(predicted, { jump: true })
    minimum = Math.min(minimum, predicted.position.y)
    wet ||= predicted.isInWater
  }
  assert.equal(wet, true)
  assert.ok(minimum > 61 && minimum < 62.6)
  assert.ok(predicted.position.y > minimum + 0.7 && predicted.position.y < 63.5)
  assert.deepEqual(state, original)
  assert.deepEqual(eye, { x: 8.50558, y: 64.91255, z: -1.96432 })
  assert.equal(physics.waterSurface({ ...state.position, y: 63.6 }), null)
  assert.equal(physics.waterSurface({ ...state.position, y: 60.2 }), null, 'a submerged head is outside surface recovery')
  assert.equal(createPhysics({ world }).waterSurface(state.position), null)
})

test('water surface inspection preserves unknown and lava rejection', () => {
  for (const replacement of [{ known: false, reason: 'not received' }, block('lava', { liquid_depth: 0 })]) {
    const physics = createPhysics({ world: { getBlock: (x, y) => y === 62 ? replacement : block('air') }, allowWater: true })
    assert.throws(() => physics.waterSurface({ x: 8.5, y: 63.29255, z: -1.9 }), /Unknown terrain|Lava/)
  }
})

test('float32 standing poses at every Overworld integer height keep full known support without changing received coordinates', () => {
  let floor = -64
  const world = { getBlock: (x, y, z) => block(y < floor ? 'stone' : 'air') }
  const physics = createPhysics({ world })
  let adjusted = 0
  for (floor = -64; floor <= 319; floor++) for (const [x, z] of [[0.5, 0.5], [-0.25, 0.05]]) {
    const received = { position: { x, y: Math.fround(floor + 1.62), z }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' }
    const originalReceived = structuredClone(received)
    const state = physics.fromServer(received)
    const originalState = structuredClone(state)
    assert.equal(state.onGround, true, `network contact at ${floor}`)
    assert.equal(state.position.y, received.position.y - 1.62)
    let next = physics.step(state, {})
    if (next.contactAdjustment) {
      adjusted++
      assert.equal(next.contactAdjustment.source, 'known_full_footprint_shape_contact')
      assert.ok(next.contactAdjustment.deltaY > 0 && next.contactAdjustment.deltaY <= 1e-4)
      assert.equal(next.contactAdjustment.toY, floor)
    }
    next = run(physics, next, {}, 3)
    assert.equal(next.position.y, floor, `neutral floor at ${floor}, ${x},${z}`)
    assert.equal(next.onGround, true, `grounded after neutral steps at ${floor}`)
    assert.deepEqual(state, originalState)
    assert.deepEqual(received, originalReceived)
  }
  assert.ok(adjusted > 200, 'covers float32 values rounded below the supporting plane')
})

test('contact tolerance also follows real half-slab shapes and preserves a normal jump from that surface', () => {
  const physics = createPhysics({ world: { getBlock: (x, y) => y === 37 ? block('oak_slab', { 'minecraft:vertical_half': 'bottom' }) : block(y < 37 ? 'stone' : 'air') } })
  const raw = { position: { x: 0.5, y: Math.fround(37.5 + 1.62), z: 0.5 }, gameMode: 'survival', rotation: { yaw: 0, pitch: 0 } }
  const state = physics.fromServer(raw)
  const before = structuredClone(state)
  const neutral = physics.step(state, {})
  assert.equal(neutral.position.y, 37.5)
  assert.equal(neutral.onGround, true)
  const jumping = physics.step(state, { jump: true })
  assert.ok(jumping.position.y > 37.9 && jumping.position.y < 38)
  assert.equal(jumping.onGround, false)
  assert.deepEqual(state, before)
})

test('larger overlap, partial support, unknown cells and ordinary airborne motion never receive a floor adjustment', () => {
  const physics = createPhysics({ world: { getBlock: (x, y) => block(y < 37 ? 'stone' : 'air') } })
  const base = physics.fromServer({ position: { x: 0.5, y: Math.fround(38.62), z: 0.5 }, gameMode: 'survival', rotation: { yaw: 0, pitch: 0 } })
  const deep = { ...base, position: { ...base.position, y: 37 - 0.00011 } }
  assert.equal(physics.step(deep, {}).contactAdjustment, null)
  const rising = { ...base, velocity: { x: 0, y: 0.1, z: 0 } }
  assert.equal(physics.step(rising, {}).contactAdjustment, null)
  const air = { ...base, position: { ...base.position, y: 37.25 }, velocity: { x: 0, y: 0, z: 0 }, onGround: false }
  const falling = run(physics, air, {}, 2)
  assert.equal(falling.contactAdjustment, null)
  assert.ok(falling.position.y < air.position.y)
  const partial = createPhysics({ world: { getBlock: (x, y) => block(x === 0 && y === 36 ? 'stone' : 'air') } })
  const edge = { ...base, position: { x: 0.95, y: base.position.y, z: 0.5 } }
  assert.equal(partial.step(edge, {}).contactAdjustment, null, 'one supported corner cannot normalize the full footprint')
  const unknown = createPhysics({ world: { getBlock: (x, y) => x === 1 && y === 36 ? { known: false, reason: 'not received' } : block(y < 37 ? 'stone' : 'air') } })
  assert.throws(() => unknown.step(edge, {}), /Unknown terrain/)
})

function dryDescentAboveWater (replacement = block('water', { liquid_depth: 0 })) {
  // Minimal geometry from the recorded descent: the player falls onto stone
  // at Y63; water is another full block below that floor, outside its body.
  const world = { getBlock: (x, y, z) => x === -9 && y === 62 && z === 14 ? replacement : block((x === -9 && z === 14 && y >= 64 && y <= 66) || (x === -8 && z === 14 && y >= 65 && y <= 67) ? 'air' : 'stone') }
  const seed = { position: { x: -8.43054131805662, y: 64.76636799395752, z: 14.50440286415122 }, velocity: { x: -0.02007055808580115, y: -0.230527368912964, z: 0 }, yaw: 92.75444743605524, pitch: 0, gameMode: 'survival', onGround: false, isInWater: false, isInLava: false, controls: {}, effects: {}, attributes: {} }
  return { world, seed }
}

test('dry collision lookahead can read known water below its full stone floor without enabling water navigation', () => {
  const { world, seed } = dryDescentAboveWater()
  const original = structuredClone(seed)
  const physics = createPhysics({ world })
  assert.equal(physics.capabilities.water, 'disabled')
  for (const controls of [{ forward: true }, {}, { back: true }]) {
    let state = seed
    for (let tick = 0; tick < 3; tick++) {
      state = physics.step(state, controls)
      assert.equal(state.isInWater, false)
    }
    assert.equal(state.position.y, 64)
    assert.equal(state.onGround, true)
  }
  // Even after the engine has cached this template, public water reads cannot
  // bypass the caller's dry-navigation policy.
  assert.throws(() => physics.blockAt({ x: -9, y: 62, z: 14 }), /Water prediction/)
  assert.deepEqual(physics.blockAt({ x: -9, y: 63, z: 14 }).shapes, [[0, 0, 0, 1, 1, 1]])
  assert.deepEqual(seed, original)
})

test('ordinary dry navigation completes a one-block descent over buried water and keeps raw inputs unchanged', () => {
  const { world } = dryDescentAboveWater()
  const navigator = createNavigator({ world })
  const snapshot = { position: { x: -7.494613819817454, y: 66.62, z: 14.509319320827943 }, rotation: { yaw: 90, pitch: 0 }, gameMode: 'survival' }
  const initialState = navigator.physics.fromServer(snapshot)
  const original = structuredClone({ snapshot, initialState })
  const route = navigator.plan(initialState, { x: -8.5, y: 64, z: 14.5 }, { maxDistance: 2 })
  assert.equal(route.ready, true, route.reason)
  const stepper = navigator.createStepper(route, initialState)
  let result
  for (let tick = 0; tick < 160; tick++) {
    result = stepper.next()
    assert.equal(result.predictedState.isInWater, false)
    if (result.phase !== 'moving') break
  }
  assert.equal(result.phase, 'awaiting_server_confirmation', result.reason)
  assert.equal(result.predictedState.position.y, 64)
  assert.equal(result.predictedState.onGround, true)
  assert.equal(result.serverConfirmed, false)
  assert.deepEqual({ snapshot, initialState }, original)
})

test('the engine-only water reader still rejects actual water contact for a dry prediction', () => {
  const world = { getBlock: (x, y) => block(y === 65 ? 'water' : y < 64 ? 'stone' : 'air', y === 65 ? { liquid_depth: 0 } : {}) }
  const physics = createPhysics({ world })
  const seed = initial(physics, { y: 64.7 })
  const original = structuredClone(seed)
  assert.equal(seed.isInWater, false)
  assert.throws(() => physics.step(seed, {}), /Water prediction/)
  assert.deepEqual(seed, original)
  const enabled = createPhysics({ world, allowWater: true })
  assert.equal(enabled.step(seed, {}).isInWater, true, 'actual contact is detected, rather than guessed from a broadphase read')
})

test('unknown terrain and unsupported or unknown secondary layers remain forbidden during dry lookahead', () => {
  for (const [replacement, pattern] of [
    [{ known: false, reason: 'unreceived buried cell' }, /Unknown terrain/],
    [{ ...block('stone'), extra: [block('water', { liquid_depth: 0 })] }, /Waterlogged/],
    [{ ...block('air'), extra: [{ ...block('water', { liquid_depth: 0 }), known: false }] }, /Unknown terrain/]
  ]) {
    const { world, seed } = dryDescentAboveWater(replacement)
    const physics = createPhysics({ world })
    const second = run(physics, seed, {}, 2)
    assert.throws(() => physics.step(second, {}), pattern)
  }
})

test('lava sealed under the full floor a falling body is less than one block above: the body lands (live 2026-11-17 21:27-21:39 JST)', () => {
  const { world, seed } = dryDescentAboveWater(block('lava', { liquid_depth: 0 }))
  const physics = createPhysics({ world })
  let state = run(physics, seed, {}, 2)
  for (let tick = 0; tick < 3; tick++) state = physics.step(state, {})
  assert.equal(state.position.y, 64)
  assert.equal(state.onGround, true)
  assert.equal(state.isInLava, false)
})

// The foot of the mine's shaft, live 2026-12-01 12:35-12:55 JST: the stone under the ladder at z 0, the landing's bottom slab
// at z 1, and the Bot held by the server on the stone's lip, 0.07 of its body on it. Before: the prediction fell through
// the stone (y 32 -> 31.5 in four ticks) and no walk had a first frame; the Bot stood there for twenty minutes.
test('feet a float32 rounding under the lip they stand on, most of the body over a lower step: the body stays, and walks off', () => {
  const world = { getBlock: (x, y, z) => y < 31 ? block('stone') : y === 31 ? (z <= 0 ? block('stone') : block('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })) : z <= 0 && !(x === 0 && z === 0) ? block('stone') : block('air') }
  const navigator = createNavigator({ world: { ...world, revision: () => 1 } })
  const physics = navigator.physics
  const state = physics.fromServer({ position: { x: 0.49609375, y: 33.62, z: 1.228515625 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  assert.ok(state.position.y < 32 && 32 - state.position.y < 1e-12, String(state.position.y))
  const next = physics.step(state, {})
  assert.equal(next.contactAdjustment?.source, 'known_partial_footprint_shape_contact')
  const rest = run(physics, next, {}, 5)
  assert.equal(rest.position.y, 32)
  assert.equal(rest.onGround, true)
  // A real gap under the feet is still a fall: the same pose 2e-5 lower (inside the full-footprint tolerance) gets no floor.
  assert.equal(physics.step({ ...state, position: { ...state.position, y: 32 - 2e-5 } }, {}).contactAdjustment, null)
  const route = navigator.plan(state, { x: 0.5, y: 31.5, z: 2.5 }, {})
  assert.equal(route.ready, true, route.reason)
  const stepper = navigator.createStepper(route, state)
  let frame = null
  for (let tick = 0; tick < 100; tick++) { frame = stepper.next(); if (frame.phase !== 'moving') break }
  assert.notEqual(frame.phase, 'failed')
  assert.ok(Math.abs(frame.predictedState.position.y - 31.5) < 1e-6 && frame.predictedState.position.z > 2, JSON.stringify(frame.predictedState.position))
})

// Live 2026-12-04 09:02-09:15 JST (.local/incidents/inside-0902-0915.log): the flooded Waterguard porch cell
// beyond the open inner iron door (15338,79,11517) holds shallow flowing_water at feet y=79 and its stone_button
// at head y=80. waterSurface must accept empty non-liquid non-hazard blocks such as stone_button above the water.
test('waterSurface accepts a wall stone_button above shallow water and allowWater navigation plans into the cell', () => {
  const world = {
    getBlock: (x, y, z) => {
      if (y < 79) return block('cobblestone')
      if (x === 0 && z === 2 && y === 79) return block('flowing_water', { liquid_depth: 3 })
      if (x === 0 && z === 2 && y === 80) return block('stone_button', { facing_direction: 3, button_pressed_bit: 0 })
      return block('air')
    },
    revision: () => 1
  }
  const navigator = createNavigator({ world, allowWater: true })
  const surface = navigator.physics.waterSurface({ x: 0.5, y: 79, z: 2.5 })
  assert.ok(surface, 'shallow water under a stone_button has a valid breathable water surface')
  assert.equal(surface.surfaceY, 80)
  assert.equal(surface.waterY, 79)

  const state = navigator.physics.fromServer({ position: { x: 0.5, y: 79 + 1.62, z: 0.5 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  const route = navigator.plan(state, { x: 0.5, y: 79, z: 2.5 }, { maxDistance: 6 })
  assert.equal(route.ready, true, route.reason)
  assert.equal(route.waypoints.at(-1).medium, 'water')
})

// Live 2026-12-04 09:28-09:38 JST (.local/incidents/porch-stuck-0928-0945.log): in the flooded Waterguard porch,
// feet at (15338.5,79.2,11517.3) sit in shallow flowing water at y=79 over waterlogged bottom slabs at y=78, with a
// stone_button at y=80 and a solid ceiling at y=81. Planning must fall back from surfaceY (80, which clips the y=81
// ceiling) to waterY (79) and allow same-surface transitions between open-headroom and 2-high ceiling cells.
test('allowWater navigation plans through a 2-high ceiling flooded porch with waterlogged bottom slabs and buttons', () => {
  const slab = () => ({
    known: true,
    name: 'minecraft:cobblestone_slab',
    properties: { 'minecraft:vertical_half': 'bottom' },
    extra: [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }]
  })
  const world = {
    getBlock: (x, y, z) => {
      if (y < 78) return block('cobblestone')
      if (y === 78) return slab()
      if (y === 79 && x >= 0 && x <= 2 && z >= 0 && z <= 2) return block('flowing_water', { liquid_depth: 2 })
      if (y === 80 && ((x === 0 && z === 0) || (x === 2 && z === 2))) return block('stone_button', { facing_direction: 3, button_pressed_bit: 0 })
      if (y === 81 && ((x === 0 && z === 0) || (x === 2 && z === 2))) return block('cobblestone')
      return block('air')
    },
    revision: () => 1
  }
  const navigator = createNavigator({ world, allowWater: true })
  const underCeiling = navigator.physics.fromServer({ position: { x: 0.507, y: 79.2 + 1.62, z: 0.3 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' }, { onGround: false })
  const route = navigator.plan(underCeiling, { x: 2.5, y: 79, z: 2.5 }, { maxDistance: 8 })
  assert.equal(route.ready, true, route.reason)
  assert.equal(route.waypoints.at(-1).medium, 'water')
  assert.equal(route.waypoints.at(-1).position.y, 79)

  // Starting from the open-headroom middle cell (y=81 air, where roundedY is surfaceY=80) into the 2-high ceiling
  // outer-door step (y=81 cobblestone, where only y=79 clears the ceiling) must also plan cleanly.
  const openMiddle = navigator.physics.fromServer({ position: { x: 1.5, y: 79.2 + 1.62, z: 2.5 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' }, { onGround: false })
  const intoCeiling = navigator.plan(openMiddle, { x: 2.5, y: 79, z: 2.5 }, { maxDistance: 6 })
  assert.equal(intoCeiling.ready, true, intoCeiling.reason)
  assert.equal(intoCeiling.waypoints.at(-1).position.y, 79)
})

// Live 2026-12-04 10:12-10:25 JST (.local/incidents/porch-water-1012-1025.log, 20261204-101316-standstill-STANDSTILL.json):
// under a waterlogged stone_stairs ceiling at y=81 above shallow porch water at y=79, buoyancy/server-correction puts
// feet a fraction of a millimetre above 79.2 (79.2 + 1.8 = 81). Planning must still resolve originWater at waterY=79,
// stepping must not trip intersectsWetSlab on ceiling contact, and low-ceiling water waypoints must not hold jump.
test('allowWater navigation plans and steps without jumping when feet press against a waterlogged 2-high ceiling at y=79.2+', () => {
  const topSlab = () => ({
    known: true,
    name: 'minecraft:cobblestone_slab',
    properties: { 'minecraft:vertical_half': 'top' },
    extra: [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }]
  })
  const wetStair = () => ({
    known: true,
    name: 'minecraft:stone_stairs',
    properties: { 'minecraft:corner': 'none', upside_down_bit: 0, weirdo_direction: 2 },
    extra: [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }]
  })
  const world = {
    getBlock: (x, y, z) => {
      if (y < 78) return block('cobblestone')
      if (y === 78) return topSlab()
      if (y === 79 && x >= 0 && x <= 2 && z >= 0 && z <= 2) return block('water', { liquid_depth: 2 })
      if (y === 80 && ((x === 0 && z === 0) || (x === 2 && z === 2))) return block('stone_button', { facing_direction: 3, button_pressed_bit: 0 })
      if (y === 81 && x === 0 && z === 0) return wetStair()
      if (y === 81 && x === 2 && z === 2) return block('cobblestone')
      return block('air')
    },
    revision: () => 1
  }
  const navigator = createNavigator({ world, allowWater: true })
  const pinned = navigator.physics.fromServer({ position: { x: 0.51, y: 79.20005 + 1.62, z: 0.495 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' }, { onGround: false })
  const toPorch = navigator.plan(pinned, { x: 0.5, y: 79, z: 1.5 }, { maxDistance: 8 })
  assert.equal(toPorch.ready, true, toPorch.reason)
  assert.equal(toPorch.waypoints.at(-1).position.y, 79)

  const toDoor = navigator.plan(pinned, { x: 2.5, y: 79, z: 2.5 }, { maxDistance: 8 })
  assert.equal(toDoor.ready, true, toDoor.reason)
  assert.equal(toDoor.waypoints.at(-1).position.y, 79)

  const stepper = navigator.createStepper(toPorch, pinned, { maxTicks: 20, sprint: false })
  const first = stepper.next()
  assert.notEqual(first.phase, 'failed', first.reason)
  assert.equal(first.controls.jump, false)
})

// Live 2026-12-04 10:47-11:00 JST (.local/incidents/porch-door-1047-1100.log, porch-blocks-1100.json):
// in the flooded Waterguard porch (x=15337..15340, z=11519) with shallow flowing water at y=79, torch/air/button at
// y=80, cobblestone above the outer-door step at (15340,81,11519), and a 3-high waterlogged lower-slab ceiling at y=82,
// buoyancy pinned feet near y=80.2 and flowing water pushed them against the west wall at x=15337.3 within float32
// wallSkin. Planning must resolve originWater at y=79 (waterY), keep all waypoints at y=79, and step without jumping.
test('allowWater navigation plans at waterY under a 3-high waterlogged slab ceiling and from wall-contact water without jumping', () => {
  const topSlab = () => ({
    known: true,
    name: 'minecraft:cobblestone_slab',
    properties: { 'minecraft:vertical_half': 'top' },
    extra: [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }]
  })
  const bottomSlab = () => ({
    known: true,
    name: 'minecraft:cobblestone_slab',
    properties: { 'minecraft:vertical_half': 'bottom' },
    extra: [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }]
  })
  const world = {
    getBlock: (x, y, z) => {
      if (y < 78) return block('cobblestone')
      if (y === 78) return topSlab()
      if (y === 82) return bottomSlab()
      if (x < 15337 || x > 15340 || z !== 11519) return block('cobblestone')
      if (y === 79) return block('water', { liquid_depth: x === 15337 ? 3 : x === 15339 ? 1 : 2 })
      if (y === 80 && x === 15337) return block('torch', { torch_facing_direction: 'south' })
      if (y === 80 && x === 15340) return block('stone_button', { facing_direction: 3, button_pressed_bit: 0 })
      if (y === 81 && x === 15340) return block('cobblestone')
      return block('air')
    },
    revision: () => 1
  }
  const navigator = createNavigator({ world, allowWater: true })
  const ceilingPinned = navigator.physics.fromServer({ position: { x: 15337.5, y: 80.20005 + 1.62, z: 11519.6 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' }, { onGround: false })
  const route = navigator.plan(ceilingPinned, { x: 15340.5, y: 79, z: 11519.5 }, { maxDistance: 8 })
  assert.equal(route.ready, true, route.reason)
  assert.ok(route.waypoints.length > 0 && route.waypoints.every(w => w.position.y === 79), 'all waypoints stay at waterY=79 under the y=82 ceiling')

  const stepper = navigator.createStepper(route, ceilingPinned, { maxTicks: 20, sprint: false })
  const first = stepper.next()
  assert.notEqual(first.phase, 'failed', first.reason)
  assert.equal(first.controls.jump, false)

  const wallPinned = navigator.physics.fromServer({ position: { x: 15337.2995, y: 80.1 + 1.62, z: 11519.6 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' }, { onGround: false })
  const fromWall = navigator.plan(wallPinned, { x: 15340.5, y: 79, z: 11519.5 }, { maxDistance: 8 })
  assert.equal(fromWall.ready, true, fromWall.reason)
  assert.ok(fromWall.waypoints.length > 0 && fromWall.waypoints.every(w => w.position.y === 79))
})

// Live 2026-12-04 13:44-14:05 JST: standing in the closed outer iron door cell (15341,79..80,11519) with a waterlogged
// stone_stairs block directly above at (15341,81,11519), stepping inward to the shallow flowing porch cell
// (15340.5,79,11519.5) (liquid_depth 2 flowing east from 15339, stone_button at y=80, cobblestone ceiling at y=81,
// waterlogged top slab floor at y=78) stalled in phase 'moving' during final settle because the current prevented
// horizontal velocity from decaying below 0.006 and pushed the body back out of the water cell.
test('allowWater navigation settles when stepping from the closed outer iron door cell into shallow flowing porch water', () => {
  const { settledInWater } = require('../src/movement/water-settle')
  const topSlab = () => ({
    known: true,
    name: 'minecraft:cobblestone_slab',
    properties: { 'minecraft:vertical_half': 'top' },
    extra: [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }]
  })
  const wetStair = () => ({
    known: true,
    name: 'minecraft:stone_stairs',
    properties: { 'minecraft:corner': 'none', upside_down_bit: 0, weirdo_direction: 0 },
    extra: [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }]
  })
  const doorHalf = upper => ({
    known: true,
    name: 'minecraft:iron_door',
    properties: { door_hinge_bit: 0, 'minecraft:cardinal_direction': 'north', open_bit: 0, upper_block_bit: upper },
    extra: []
  })
  const world = {
    getBlock: (x, y, z) => {
      if (y < 78) return block('cobblestone')
      if (y === 78) return topSlab()
      if (z !== 11519 || x < 15339 || x > 15342) return block('cobblestone')
      if (x === 15341 && y === 79) return doorHalf(0)
      if (x === 15341 && y === 80) return doorHalf(1)
      if (x === 15341 && y === 81) return wetStair()
      if (x === 15340 && y === 79) return block('water', { liquid_depth: 2 })
      if (x === 15340 && y === 80) return block('stone_button', { facing_direction: 3, button_pressed_bit: 0 })
      if (x === 15340 && y === 81) return block('cobblestone')
      if (x === 15339 && y === 79) return block('water', { liquid_depth: 1 })
      if (y >= 82) return block('cobblestone')
      return block('air')
    },
    revision: () => 1
  }
  const navigator = createNavigator({ world, allowWater: true })
  const target = { x: 15340.5, y: 79, z: 11519.5 }

  for (const startX of [15341.4, 15340.8]) {
    const start = navigator.physics.fromServer({ position: { x: startX, y: 79 + 1.62, z: 11519.5 }, rotation: { yaw: 90, pitch: 0 }, gameMode: 'survival' }, { onGround: true })
    const route = navigator.plan(start, target, { maxDistance: 8 })
    assert.equal(route.ready, true, `startX=${startX}: ${route.reason}`)
    const stepper = navigator.createStepper(route, start, { maxTicks: 120, sprint: false })
    let frame
    for (let i = 0; i < 120; i++) {
      frame = stepper.next()
      if (frame.phase !== 'moving') break
    }
    assert.equal(frame.phase, 'awaiting_server_confirmation', `startX=${startX}: ${frame.reason}`)
    assert.ok(Math.hypot(frame.predictedState.position.x - target.x, frame.predictedState.position.z - target.z) <= 0.35)
    assert.ok(frame.steps < 80, `startX=${startX}: expected prompt settle, took ${frame.steps} ticks`)
  }

  // Still water keeps the strict < 0.006 horizontal speed threshold; flowing and falling water accept bounded current drift.
  const stillWaterBlock = { name: 'water', metadata: 0 }
  const flowingWaterBlock = { name: 'water', metadata: 2 }
  const fallingWaterBlock = { name: 'water', metadata: 8 }
  const driftingState = { position: { x: 15340.5, y: 79, z: 11519.5 }, velocity: { x: 0.03, y: 0, z: 0 } }
  assert.equal(settledInWater(driftingState, { waterAt: () => ({ surfaceY: 80 }), geometryBlockAt: () => stillWaterBlock, allowWater: true }), false)
  assert.equal(settledInWater(driftingState, { waterAt: () => ({ surfaceY: 80 }), geometryBlockAt: () => flowingWaterBlock, allowWater: true }), true)
  assert.equal(settledInWater(driftingState, { waterAt: () => ({ surfaceY: 80 }), geometryBlockAt: () => fallingWaterBlock, allowWater: true }), true)
})

// Live 2026-12-04 14:22-15:04 JST: walking to inner.outside (15338.5, 79, 11517.5) in the flooded porch failed with
// 'Movement stopped at an unexpected persistent collision' because flowing water pushed the swimmer west into the
// corner block (15337, 79, 11517) where pure forward input balanced the current, and settling also needed water tolerance.
test('movement controller allows horizontal wall contact during water settling without aborting at 4 ticks', t => {
  const { createMovement } = require('../src/movement/movement')
  t.mock.timers.enable({ apis: ['setInterval'] })
  const topSlab = () => ({
    known: true,
    name: 'minecraft:cobblestone_slab',
    properties: { 'minecraft:vertical_half': 'top' },
    extra: [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }]
  })
  const bottomSlab = () => ({
    known: true,
    name: 'minecraft:cobblestone_slab',
    properties: { 'minecraft:vertical_half': 'bottom' },
    extra: [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }]
  })
  const doorHalf = upper => ({
    known: true,
    name: 'minecraft:iron_door',
    properties: { door_hinge_bit: 0, 'minecraft:cardinal_direction': 'east', open_bit: 0, upper_block_bit: upper },
    extra: []
  })
  const world = {
    getBlock: (x, y, z) => {
      if (y < 78) return block('cobblestone')
      if (y === 78) return topSlab()
      if (y >= 82) return bottomSlab()
      if (x === 15338 && z === 11516 && (y === 79 || y === 80)) return doorHalf(y - 79)
      if (x === 15338 && z === 11517 && y === 79) return block('water', { liquid_depth: 2 })
      if (x === 15338 && z === 11517 && y === 80) return block('stone_button', { facing_direction: 5, button_pressed_bit: 0 })
      if (x === 15338 && z === 11518 && y === 79) return block('water', { liquid_depth: 1 })
      if (x === 15337 && z === 11518 && y === 79) return block('water', { liquid_depth: 2 })
      if (x === 15339 && z === 11518 && y >= 79 && y <= 81) return block('water', { liquid_depth: 8 })
      if (x >= 15337 && x <= 15338 && z === 11518 && y >= 80 && y <= 81) return block('air')
      return block('cobblestone')
    },
    revision: () => 1
  }
  const errors = []
  let elapsed = 0
  const state = {
    phase: 'spawned',
    gameMode: 'survival',
    health: 20,
    dimension: 'overworld',
    position: { x: 15337.5, y: 79 + 1.62, z: 11518.5 },
    rotation: { yaw: 0, pitch: 0 },
    positionSource: 'server_post_move',
    positionUpdatedAt: 0
  }
  const movement = createMovement({
    world,
    version: '1.26.60',
    allowWater: true,
    startGame: { current_tick: 1000n },
    startGameReceivedAt: 0,
    clock: () => elapsed,
    getState: () => structuredClone(state),
    client: { queue: (name, packet) => ({ tick: packet.tick }) },
    onError: err => errors.push(err)
  })
  t.after(() => movement.stop('test done'))
  movement.start({ x: 15338.5, y: 79, z: 11517.5 }, { allowWater: true, maxDistance: 8, maxTicks: 200 })
  for (let i = 0; i < 200 && ['moving', 'settling'].includes(movement.snapshot().phase); i++) {
    elapsed += 50
    t.mock.timers.tick(50)
  }
  const snap = movement.snapshot()
  movement.stop('test done')
  assert.equal(errors.length, 0, errors[0]?.message)
  assert.equal(snap.phase, 'awaiting_server_confirmation', snap.reason)
})
