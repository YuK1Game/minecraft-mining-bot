'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')

// Live 2026-11-17 14:48-14:57 JST: the Bot stood on the base chest inside the
// house (feet 77.95) and every walk was refused with
// 「Wait for a supported landing before planning」.
const block = (name, properties = {}) => ({ known: true, name: `minecraft:${name}`, properties, extra: [] })
const world = { getBlock: (x, y, z) => y <= 76 ? block('cobblestone') : x === 0 && y === 77 && z === 0 ? block('chest', { 'minecraft:cardinal_direction': 'south' }) : block('air') }

function onChest (navigator) {
  // Let the body come to rest on the chest from just above it.
  let state = navigator.physics.fromServer({ position: { x: 0.5, y: 78.1 + 1.62, z: 0.5 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  for (let i = 0; i < 20; i++) state = navigator.physics.step(state, {})
  return state
}

test('the body steps off a chest onto the floor beside it', () => {
  const navigator = createNavigator({ world })
  const initial = onChest(navigator)
  assert.equal(initial.onGround, true)
  assert.ok(initial.position.y > 77.5 && initial.position.y < 78, `feet ${initial.position.y}`)
  assert.equal(navigator.plan(initial, { x: -0.5, y: 77, z: 0.5 }).ready, false)
  const route = navigator.plan(initial, { x: -0.5, y: 77, z: 0.5 }, { lowStepDown: true, maxDistance: 2 })
  assert.equal(route.ready, true, route.reason)
  const stepper = navigator.createStepper(route, initial)
  let frame = null
  for (let i = 0; i < 60; i++) { frame = stepper.next(); if (frame.phase !== 'moving') break }
  assert.equal(frame.phase, 'awaiting_server_confirmation')
  assert.ok(Math.abs(frame.predictedState.position.y - 77) < 0.05)
})

test('the player can step up one eighth from confirmed soul sand to a normal tread with a fully simulated landing', async () => {
  const { createScaffoldPorts } = require('../src/modes/player-scaffold-ports')
  const getBlock = (x, y, z) => {
    const name = y === 77 && x === 0 && z === 0 ? 'soul_sand' : y <= 77 ? 'netherrack' : 'air'
    return { ...block(name), boundingBox: name === 'air' ? 'empty' : 'block' }
  }
  const nav = createNavigator({ world: { getBlock } })
  let state = onChest(nav)
  assert.equal(state.onGround, true)
  assert.equal(state.position.y, 77.875)
  let trace
  const movement = { start: (target, options) => {
    const route = nav.plan(state, target, options)
    if (!route.ready) throw Error(route.reason)
    assert.equal(route.serverConfirmed, false)
    trace = route.predictedTrace
    const stepper = nav.createStepper(route, state)
    for (let i = 0; i < 40; i++) {
      const frame = stepper.next()
      state = frame.predictedState
      if (frame.phase === 'awaiting_server_confirmation') return
    }
    assert.fail('landing not reached')
  } }
  const ports = createScaffoldPorts({ operations: { movement }, getBlock, getFeet: () => state.position,
    getMotion: () => ({ phase: 'idle' }), getInventory: () => ({ known: true, items: [] }) })
  assert.equal(await ports.stepOff({ x: 2.5, y: 78, z: 0.5 }), true)
  assert.ok(trace.length > 2 && trace.every(p => p.y >= 77.875 && p.y <= 78))
  assert.equal(state.position.y, 78)
  assert.equal(state.onGround, true)
})

test('an eighth-block rise still needs a dry stable origin, open headroom and a fully supported destination', () => {
  for (const issue of ['falling', 'missing', 'unknown', 'ceiling', 'fire', 'incomplete', 'edge']) {
    const nav = createNavigator({ world: { getBlock: (x, y, z) => {
      if (x === 1 && z === 0) {
        if (issue === 'unknown' && y === 77) return { known: false }
        if (issue === 'missing' && y === 77) return block('air')
        if (issue === 'ceiling' && y === 79) return block('netherrack')
        if (issue === 'fire' && y === 78) return block('fire', { age: 0 })
        if (issue === 'incomplete' && y === 78) return block('fire')
      }
      if (x === 0 && z === 0 && y === 77) return block('soul_sand')
      return block(y <= 77 ? 'netherrack' : 'air')
    } } })
    const state = onChest(nav)
    if (issue === 'falling') state.onGround = false
    const dest = { x: issue === 'edge' ? 1.04 : 1.5, y: 78, z: 0.5 }
    assert.equal(nav.plan(state, dest, { lowStepDown: true, maxDistance: 2 }).ready, false, issue)
  }
})

test('the step-down is refused from whole-block ground and onto unsupported cells', () => {
  const navigator = createNavigator({ world })
  const floor = navigator.physics.fromServer({ position: { x: 2.5, y: 77 + 1.62, z: 0.5 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  assert.equal(navigator.plan(floor, { x: 2.5, y: 77, z: 1.5 }, { lowStepDown: true, maxDistance: 2 }).ready, false)
  const initial = onChest(navigator)
  assert.equal(navigator.plan(initial, { x: -0.5, y: 76, z: 0.5 }, { lowStepDown: true, maxDistance: 2 }).ready, false)
})
