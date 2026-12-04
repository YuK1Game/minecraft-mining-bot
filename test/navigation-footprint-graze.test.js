'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { waterguardWorld, received } = require('./helpers/waterguard-world')
const { createNavigator } = require('../src/movement/navigation')

// Live 2026-12-05 00:12-00:30 JST: on the Bot's own dirt in the waterguard's chest aisle, pressed against a chest,
// feet (15327.556, 80, 11511.2976) reached 0.0024 into the chest's column. The origin was never proved, so every
// walk sent no movement input and the Bot stood there for 18 minutes.
test('a body grazing a chest column by millimetres still walks off its own dirt', () => {
  const origin = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  for (const [x, y, z] of [[15327, 79, 11511], [15327, 79, 11512], [15327, 79, 11514]]) f.set({ x, y, z }, received('dirt'))
  const nav = createNavigator({ world: { getBlock: f.getBlock } })
  const feet = { x: 15327.5564683229, y: 80, z: 11511.297579308652 }
  const pose = nav.physics.fromServer({ position: { ...feet, y: feet.y + 1.62 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  assert.equal(nav.verifyOrigin(pose, { stablePartialOrigin: true }), true)
  const target = { x: 15329.5, y: 79, z: 11511.5 }
  const route = nav.plan(pose, target)
  assert.equal(route.ready, true, route.reason)
  const stepper = nav.createStepper(route, pose, { maxTicks: 200, sprint: false })
  let frame
  for (let i = 0; i < 200; i++) { frame = stepper.next(); if (frame.phase !== 'moving') break }
  assert.equal(frame.phase, 'awaiting_server_confirmation', frame.reason)
  assert.ok(Math.hypot(frame.predictedState.position.x - target.x, frame.predictedState.position.z - target.z) < 0.3)
})

test('a body over a real neighbouring gap still is not a full footprint', () => {
  const origin = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  f.set({ x: 15327, y: 79, z: 11511 }, received('dirt'))
  const nav = createNavigator({ world: { getBlock: f.getBlock } })
  // 0.2 into the next column, over the aisle floor a block down: a ledge, not full support.
  const feet = { x: 15327.5, y: 80, z: 11511.9 }
  const pose = nav.physics.fromServer({ position: { ...feet, y: feet.y + 1.62 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  assert.equal(nav.verifyOrigin(pose), false)
})
