'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')
const block = (name, properties = {}) => ({ known: true, name: 'minecraft:' + name, boundingBox: name === 'air' ? 'empty' : 'block', properties, extra: [] })
const slab = block('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })
const position = { x: 22.290068319837747, y: 13.62, z: -22.461113807077812 }
const target = { x: 21.5, y: 11.5, z: -21.5 }

function aisle (version) {
  const world = { getBlock: (x, y, z) => {
    if (y < 11 || y >= 15) return block('stone')
    if (y === 11) return x === 22 && [-23, -24].includes(z) ? block('stone') : slab
    return block('air')
  } }
  const nav = createNavigator({ version, world })
  let state = nav.physics.fromServer({ position, rotation: { yaw: -100.49, pitch: 40 }, gameMode: 'survival' })
  for (let tick = 0; tick < 5; tick++) state = nav.physics.step(state, {})
  const route = nav.plan(state, target, { maxDistance: 6 })
  assert.equal(route.ready, true)
  assert.deepEqual(route.waypoints[0].position, { x: 22.5, y: 12, z: -22.5 })
  return { world, state, route, stepper: nav.createStepper(route, state, { maxTicks: 100, sprint: false }) }
}

for (const version of ['1.26.60', '1.26.70']) test(`mine chest footing overhang can recenter before stepping onto slabs (${version})`, () => {
  const { stepper, state } = aisle(version)
  const origin = { ...state.position }
  let frame = stepper.next()
  assert.equal(frame.controls.forward, true)
  assert.ok(frame.predictedState.position.x > 22.3)
  assert.equal(frame.predictedState.position.y, 12)
  for (let tick = 0; tick < 70 && frame.phase === 'moving'; tick++) frame = stepper.next()
  assert.deepEqual(state.position, origin)
  assert.equal(frame.phase, 'awaiting_server_confirmation', frame.reason)
  assert.equal(frame.serverConfirmed, false)
  assert.equal(frame.predictedState.position.y, 11.5)
  assert.ok(Math.hypot(frame.predictedState.position.x - target.x, frame.predictedState.position.z - target.z) <= 0.2)
})

test('the edge correction is not admitted after a missing, wet or unconfirmed lower slab', () => {
  for (const bad of [{ known: false }, { ...slab, extra: [block('water')] }, block('air'), block('cobblestone_slab')]) {
    const { world, stepper } = aisle('1.26.70'), read = world.getBlock
    world.getBlock = (x, y, z) => x === 21 && y === 11 && z === -23 ? bad : read(x, y, z)
    const frame = stepper.next()
    assert.notEqual(frame.controls.forward, true)
    assert.equal(frame.serverConfirmed, false)
  }
})

function pocket (version) {
  const rock = block('deepslate', { pillar_axis: 'y' })
  const world = { getBlock: (x, y, z) => {
    if (y <= -21 || y >= -16) return rock
    if (x === 21 && z === 5) return block('air')
    if (x === 19 || x === 20) return y === -20 ? slab : block('air')
    return rock
  } }
  const nav = createNavigator({ version, world })
  const position = { x: 20.709797827408057, y: -17.88, z: 5.451503529276852 }
  let state = nav.physics.fromServer({ position, rotation: { yaw: -90, pitch: 30 }, gameMode: 'survival' })
  for (let tick = 0; tick < 5; tick++) state = nav.physics.step(state, {})
  const target = { x: 20.5, y: -19.5, z: 5.5 }
  const route = nav.plan(state, target, { maxDistance: 6 })
  assert.equal(route.ready, true)
  return { world, target, stepper: nav.createStepper(route, state, { maxTicks: 100, sprint: false }) }
}

for (const version of ['1.26.60', '1.26.70']) test(`return over a half-slab beside a dry pocket before refilling it (${version})`, () => {
  const { stepper, target } = pocket(version)
  let frame = stepper.next()
  assert.equal(frame.controls.forward, true)
  for (let n = 0; n < 40 && frame.phase === 'moving'; n++) {
    assert.equal(frame.predictedState.position.y, target.y)
    frame = stepper.next()
  }
  assert.equal(frame.phase, 'awaiting_server_confirmation', frame.reason)
  assert.equal(frame.serverConfirmed, false)
  assert.ok(Math.hypot(frame.predictedState.position.x - target.x, frame.predictedState.position.z - target.z) <= 0.2)
})

test('no centring allowance for a wet, deep or unobserved vein floor', () => {
  for (const bad of [{ known: false }, block('water'), block('air'), { ...block('stone'), extra: [block('water')] }]) {
    const { stepper, world } = pocket('1.26.70'), read = world.getBlock
    world.getBlock = (x, y, z) => x === 21 && y === -21 && z === 5 ? bad : read(x, y, z)
    const frame = stepper.next()
    assert.notEqual(frame.controls.forward, true)
    assert.equal(frame.serverConfirmed, false)
  }
})
