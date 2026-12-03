'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createPhysics } = require('../src/movement/physics')
const { createNavigator } = require('../src/movement/navigation')
const { low } = require('../src/modes/low-block')
const { openDoorCell, isDoor } = require('../src/movement/door-cell')
const { ladderAt } = require('../src/movement/ladder-geometry')
const { accessLayout } = require('../src/modes/house/waterguard-access')
const { waterguardWorld, received } = require('./helpers/waterguard-world')

const initial = (physics, feet, yaw = 0) => physics.fromServer({ position: { ...feet, y: feet.y + 1.62 }, rotation: { yaw, pitch: 0 }, gameMode: 'survival' })
function follow (navigator, from, to) {
  const pose = initial(navigator.physics, from), route = navigator.plan(pose, to)
  assert.equal(route.ready, true, route.reason)
  const stepper = navigator.createStepper(route, pose, { maxTicks: 240, sprint: false })
  let frame
  for (let i = 0; i < 240; i++) {
    frame = stepper.next()
    assert.equal(frame.predictedState.isInWater, false, 'a dry upper surface never becomes swimming')
    if (frame.phase !== 'moving') break
  }
  assert.equal(frame.phase, 'awaiting_server_confirmation', frame.reason)
  assert.equal(frame.serverConfirmed, false, 'a simulation is not Realm acceptance')
  assert.ok(Math.hypot(frame.predictedState.position.x - to.x, frame.predictedState.position.z - to.z) < 0.3)
  return frame
}

test('real navigation and physics cross the wet upper floor and dry roof above the wet ceiling', () => {
  const f = waterguardWorld(), navigator = createNavigator({ world: { getBlock: f.getBlock } }), at = (x, y, z) => ({ x: f.origin.x + x, y: f.origin.y + y, z: f.origin.z + z })
  follow(navigator, at(13.5, 1, 9.5), at(5.5, 1, 9.5))
  follow(navigator, at(13.5, 6, 9.5), at(5.5, 6, 9.5))
  assert.equal(navigator.physics.capabilities.waterloggedSolids, 'collision-only')
  assert.equal(navigator.physics.capabilities.waterloggedUpperSlabSurface, true)
  assert.equal(low(received('cobblestone_slab', { 'minecraft:vertical_half': 'top' })), false)
  assert.equal(low(received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })), true)
})

test('unsafe or unknown waterlogged shapes are refused, and removing the dry roof does not expose modeled water', () => {
  const water = received('water', { liquid_depth: 0 }), upper = received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }, [water])
  for (const raw of [
    { ...upper, extra: [{ ...water, known: false }] },
    { ...upper, extra: [received('water', { liquid_depth: 1 })] },
    received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }, [received('water', { liquid_depth: 1 })]),
    received('stone_stairs', { 'minecraft:corner': 'none', upside_down_bit: 0, weirdo_direction: 0 }, [received('water', { liquid_depth: 1 })])
  ]) {
    const physics = createPhysics({ world: { getBlock: () => raw } })
    assert.throws(() => physics.blockAt({ x: 0, y: 64, z: 0 }))
  }
  const f = waterguardWorld(), physics = createPhysics({ world: { getBlock: f.getBlock } })
  const feet = { x: f.origin.x + 10.5, y: f.origin.y + 6, z: f.origin.z + 9.5 }, state = initial(physics, feet)
  assert.doesNotThrow(() => physics.step(state, {}))
  f.set({ x: f.origin.x + 10, y: f.origin.y + 5, z: f.origin.z + 9 }, received('air'))
  // Without the dry roof the body lands on the top of the watered roof slab; it never enters the slab's cell below that.
  let fallen = state
  assert.doesNotThrow(() => { for (let i = 0; i < 12; i++) fallen = physics.step(fallen, {}) })
  assert.ok(fallen.position.y >= f.origin.y + 4.5 - 1e-3)
  const wetWorld = { getBlock: (x, y, z) => y === 64 ? upper : received(y < 64 ? 'stone' : 'air') }, wetPhysics = createPhysics({ world: wetWorld })
  const submerged = { ...initial(wetPhysics, { x: 0.5, y: 65, z: 0.5 }), position: { x: 0.5, y: 64.4, z: 0.5 } }
  assert.throws(() => wetPhysics.step(submerged, {}), /waterlogged slab/)
})

test('received open iron doors allow actual passage in all four orientations, including an unchanged upper open bit', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const f = waterguardWorld({ rotation }), layout = accessLayout(f.origin), navigator = createNavigator({ world: { getBlock: f.getBlock } })
    for (const door of [layout.outer, layout.inner]) {
      const [lower, upper] = door.step.cells
      assert.equal(isDoor(f.getBlock(lower.x, lower.y, lower.z)), false, 'an iron door must not receive the wood-door click')
      assert.equal(openDoorCell(f.getBlock, lower.x, lower.y, lower.z), false)
      const closed = navigator.physics.blockAt(lower).shapes
      const old = f.getBlock(lower.x, lower.y, lower.z); f.set(lower, { ...old, properties: { ...old.properties, open_bit: 1 } })
      assert.equal(openDoorCell(f.getBlock, upper.x, upper.y, upper.z), true)
      assert.notDeepEqual(navigator.physics.blockAt(lower).shapes, closed)
      assert.deepEqual(navigator.physics.blockAt(lower).shapes, navigator.physics.blockAt(upper).shapes)
      follow(navigator, door.outside, door.inside)
      f.setOpen(door.step, false)
    }
  }
})

test('roof hatch is a ladder contact only while aligned, open, dry and supported over a received rung', () => {
  const f = waterguardWorld(), layout = accessLayout(f.origin), at = layout.hatch.position
  assert.equal(ladderAt(f.getBlock, at), null)
  f.setOpen(layout.hatch, true)
  assert.equal(ladderAt(f.getBlock, at)?.hatch, true)
  const known = f.getBlock(at.x, at.y, at.z)
  f.set(at, { ...known, properties: { ...known.properties, direction: (known.properties.direction + 1) % 4 } })
  assert.equal(ladderAt(f.getBlock, at), null)
  f.set(at, { ...known, extra: [received('water', { liquid_depth: 0 })] })
  assert.equal(ladderAt(f.getBlock, at), null)
  f.set(at, known); f.set({ ...at, y: at.y - 1 }, { known: false })
  assert.equal(ladderAt(f.getBlock, at), null)
})

module.exports = { initial }

test('a waterlogged stair is read as its collision only: a body beside it falls and lands, a body inside it is refused (live 2026-12-02 16:49 JST)', () => {
  const water = received('water', { liquid_depth: 0 })
  const stair = received('stone_stairs', { 'minecraft:corner': 'none', upside_down_bit: 0, weirdo_direction: 2 }, [water])
  // Floor at y63; the wet stair at (1, 64, -1) beside the column the Bot hangs over.
  const getBlock = (x, y, z) => y <= 63 ? received('stone') : x === 1 && y === 64 && z === -1 ? stair : received('air')
  const physics = createPhysics({ world: { getBlock } })
  assert.equal(physics.blockAt({ x: 1, y: 64, z: -1 }).waterloggedSolid, true)
  let state = { ...initial(physics, { x: 0.79, y: 64, z: 0.33 }), position: { x: 0.79, y: 64.17, z: 0.33 }, onGround: false }
  for (let i = 0; i < 20 && !state.onGround; i++) state = physics.step(state, {})
  assert.equal(state.onGround, true)
  assert.ok(Math.abs(state.position.y - 64) < 1e-6)
  const inside = { ...initial(physics, { x: 1.5, y: 65, z: -0.5 }), position: { x: 1.5, y: 64.6, z: -0.5 } }
  assert.throws(() => physics.step(inside, {}), /waterlogged/)
})

test('an uncovered waterlogged lower slab is collision-only: stepping above/beside it works, entering or standing on it is refused (live 2026-12-03 22:18 JST)', () => {
  const water = received('water', { liquid_depth: 0 })
  const wetLower = received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }, [water])
  // Stand at (15339.1, 84.0, 11515.5) on (15339, 83, 11515), overhanging uncovered wet lower slab at (15338, 82, 11515).
  const getBlock = (x, y, z) => {
    if (x === 15338 && y === 82 && z === 11515) return wetLower
    if (x === 15339 && y === 83 && z === 11515) return received('cobblestone')
    if (x === 15339 && y === 82 && z === 11515) return received('cobblestone')
    return y <= 81 ? received('stone') : received('air')
  }
  const navigator = createNavigator({ world: { getBlock } }), physics = navigator.physics
  assert.equal(physics.blockAt({ x: 15338, y: 82, z: 11515 }).waterloggedSolid, true)
  const state = initial(physics, { x: 15339.1, y: 84.0, z: 11515.5 })
  assert.doesNotThrow(() => physics.step(state, {}))
  const inWet = { ...initial(physics, { x: 15338.5, y: 83, z: 11515.5 }), position: { x: 15338.5, y: 82.2, z: 11515.5 } }
  assert.throws(() => physics.step(inWet, {}), /waterlogged/)
  assert.equal(navigator.validateRoutePoint({ x: 15338.5, y: 82.2, z: 11515.5 }, 'land'), false)
})

test('the top of a watered roof slab is walked on, so the dry cells left between watered ones are no islands (live 2026-12-03 23:28 JST)', () => {
  const water = received('water', { liquid_depth: 0 })
  const wetLower = received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }, [water])
  const dryLower = received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })
  // A roof row at y 82: dry at x 0, watered at x 1..3, dry at x 4.
  const getBlock = (x, y, z) => y === 82 && z === 0 && x >= 0 && x <= 4 ? (x === 0 || x === 4 ? dryLower : wetLower) : y <= 81 ? received('stone') : received('air')
  const navigator = createNavigator({ world: { getBlock } }), physics = navigator.physics
  assert.equal(physics.blockAt({ x: 2, y: 82, z: 0 }).waterloggedLowerSlab, true)
  assert.equal(navigator.validateRoutePoint({ x: 2.5, y: 82.5, z: 0.5 }, 'land'), true)
  const state = initial(physics, { x: 2.5, y: 82.5, z: 0.5 })
  let s = state
  assert.doesNotThrow(() => { for (let i = 0; i < 4; i++) s = physics.step(s, { forward: true }) })
  assert.ok(Math.abs(s.position.y - 82.5) < 1e-3)
  const { wetColumn } = require('../src/movement/water-ledges')
  assert.equal(wetColumn(getBlock, { x: 2.5, y: 82.5, z: 0.5 }), null)
  assert.equal(wetColumn(getBlock, { x: 0.8, y: 82.5, z: 0.5 }), null)
})

test('a route keeps off watered roof slabs while a dry way goes, and crosses them only when none does (live 2026-12-03 23:40-23:47 JST)', () => {
  const water = received('water', { liquid_depth: 0 })
  const wetLower = received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }, [water])
  const dryLower = received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })
  // Roof rows z 0..2 at y 82, x 0..4. Row z 1 watered at x 1..3; rows z 0 and z 2 dry unless closed.
  const build = closed => (x, y, z) => {
    if (y === 82 && x >= 0 && x <= 4 && z >= 0 && z <= 2) return z === 1 && x >= 1 && x <= 3 || closed && z !== 1 && x >= 1 && x <= 3 ? wetLower : dryLower
    return y <= 81 ? received('stone') : received('air')
  }
  for (const closed of [false, true]) {
    const navigator = createNavigator({ world: { getBlock: build(closed) } })
    const route = navigator.plan(initial(navigator.physics, { x: 0.5, y: 82.5, z: 1.5 }), { x: 4.5, y: 82.5, z: 1.5 })
    assert.equal(route.ready, true, route.reason)
    const wet = route.waypoints.filter(w => w.position.x > 1 && w.position.x < 4 && Math.floor(w.position.z) === 1)
    if (!closed) assert.equal(wet.length, 0)
    else assert.ok(route.waypoints.length > 0)
  }
})
