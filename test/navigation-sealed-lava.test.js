'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')

const block = (name, properties = {}) => ({ known: true, name: `minecraft:${name}`, properties, extra: [] })
// Real Realm 2026-11-16 16:58-17:20 JST: a corridor at y -2 whose next cell has
// lava two blocks under the feet, below a tuff floor.
function scene ({ floor = 'tuff' } = {}) {
  const world = {
    getBlock: (x, y, z) => {
      if (z === 0 && x >= 0 && x <= 1 && (y === -2 || y === -1)) return block('air')
      if (x === 1 && y === -4 && z === 0) return block('lava', { liquid_depth: 0 })
      if (x === 1 && y === -3 && z === 0) return floor === 'tuff' ? block('tuff') : block('air')
      return block('stone')
    }
  }
  const navigator = createNavigator({ world })
  const initial = navigator.physics.fromServer({ position: { x: 0.5424, y: -0.38, z: 0.5 }, rotation: { yaw: -90, pitch: 0 }, gameMode: 'survival' })
  return { navigator, initial }
}

test('lava sealed under the floor of the next cell does not stop the walk', () => {
  const { navigator, initial } = scene()
  const route = navigator.plan(initial, { x: 1.5, y: -2, z: 0.5 })
  assert.equal(route.ready, true)
  const stepper = navigator.createStepper(route, initial)
  let frame
  for (let i = 0; i < 100; i++) { frame = stepper.next(); if (frame.phase !== 'moving') break }
  assert.equal(frame.phase, 'awaiting_server_confirmation', frame.reason)
  assert.ok(Math.abs(frame.predictedState.position.x - 1.5) <= 0.35)
  assert.equal(frame.predictedState.position.y, -2)
})

test('open lava below the next cell is still never walked over', () => {
  const { navigator, initial } = scene({ floor: 'none' })
  let reached = false
  try {
    const route = navigator.plan(initial, { x: 1.5, y: -2, z: 0.5 })
    if (route.ready) {
      const stepper = navigator.createStepper(route, initial)
      let frame
      for (let i = 0; i < 100; i++) { frame = stepper.next(); if (frame.phase !== 'moving') break }
      reached = frame.phase === 'awaiting_server_confirmation'
    }
  } catch { /* refused */ }
  assert.equal(reached, false)
  assert.throws(() => navigator.physics.step({ ...initial, position: { x: 1.5, y: -2.9, z: 0.5 }, onGround: false }, {}), /[Ll]ava/)
})

test('a body hanging 0.23 above a floor sealed over lava lands instead of refusing (live 2026-11-17 21:27-21:39 JST)', () => {
  const world = { getBlock: (x, y, z) => y >= 65 ? block('air') : y === 64 ? block('netherrack') : y === 63 && x === 0 && z === 0 ? block('lava', { liquid_depth: 0 }) : block('stone') }
  const navigator = createNavigator({ world })
  const initial = navigator.physics.fromServer({ position: { x: 0.5736, y: 65.2315 + 1.62, z: 0.4986 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  let state = { ...initial, onGround: false, velocity: { x: 0, y: -0.377, z: 0 } }
  for (let i = 0; i < 10; i++) state = navigator.physics.step(state, {})
  assert.equal(state.onGround, true)
  assert.ok(Math.abs(state.position.y - (65 + 1.62)) < 1e-6 || Math.abs(state.position.y - 65) < 1e-6, String(state.position.y))
})

test('open lava in a neighbouring column outside the footprint does not block settling, but stepping into that column is still rejected (live 2026-12-06 21:11 JST)', () => {
  // Bot hangs at (0.328, -44.834, 0.769) over the rim of (0, -46, 1) with open lava at x=-1.
  const world = {
    getBlock: (x, y, z) => {
      if (x === -1 && ((y === -46 && (z === 0 || z === 1)) || (y === -45 && z === 1))) return block('lava', { liquid_depth: 2 })
      if (y <= -47) return block('deepslate')
      if (y === -46 && x === 0 && z === 1) return block('deepslate')
      if (y === -46 && x === 0 && z === 0) return block('air')
      if (y >= -45) return block('air')
      return block('deepslate')
    }
  }
  const navigator = createNavigator({ world })
  const initial = navigator.physics.fromServer({ position: { x: 0.328, y: -44.834 + 1.62, z: 0.769 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  const settler = navigator.createSettler({ ...initial, onGround: false, velocity: { x: 0, y: 0, z: 0 } }, { maxTicks: 40, maxDrop: 1, maxHorizontal: 1 })
  let frame
  for (let i = 0; i < 40; i++) { frame = settler.next(); if (frame.phase !== 'settling') break }
  assert.equal(frame.phase, 'awaiting_server_confirmation', frame.reason)
  assert.equal(frame.predictedState.onGround, true)
  assert.ok(Math.abs(frame.predictedState.position.y - (-45)) < 1e-5, String(frame.predictedState.position.y))
  // Moving horizontally into the open lava column (x < 0.3 overlaps x=-1) is still rejected.
  assert.throws(() => navigator.physics.step({ ...frame.predictedState, velocity: { x: -0.25, y: 0, z: 0 } }, {}), /[Ll]ava/)
})
