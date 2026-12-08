'use strict'
// Live 2026-12-09 00:03-00:28 JST: the server put the Bot at x 15342.2998 (float32), 0.0002 into the column of a watered
// wall and watered stairs; every idle frame threw 「Entering a waterlogged slab is unsupported」, no input went out and
// the server stopped ticking the player (no fall, no regeneration) at health 3.9.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createPhysics } = require('../src/movement/physics')
const { intersectsWetSlab } = require('../src/movement/waterlogged-slab')
const { stationaryFrame } = require('../src/runtime/idle-frame-fallback')

const W = { known: true, name: 'minecraft:water', properties: { liquid_depth: 0 } }
const b = (name, properties = {}, extra = []) => ({ known: true, name: 'minecraft:' + name, properties, extra })
const stairs = d => b('stone_stairs', { 'minecraft:corner': 'none', upside_down_bit: 0, weirdo_direction: d }, [W])
const slab = half => b('cobblestone_slab', { 'minecraft:vertical_half': half }, [W])
const wall = (e, n, s, w) => b('cobblestone_wall', { wall_connection_type_east: e, wall_connection_type_north: n, wall_connection_type_south: s, wall_connection_type_west: w, wall_post_bit: 1 }, [W])
const C = b('cobblestone'), AIR = { known: true, name: 'minecraft:air', properties: {}, extra: [] }

function outerDoorWorld () {
  const map = new Map(), set = (x, y, z, v) => map.set(`${x},${y},${z}`, v)
  for (let x = 15336; x <= 15348; x++) for (let z = 11512; z <= 11528; z++) for (let y = 70; y <= 78; y++) set(x, y, z, C)
  for (let z = 11517; z <= 11521; z++) set(15341, 78, z, slab('top'))
  set(15342, 78, 11519, slab('top'))
  for (const y of [79, 80]) { set(15340, y, 11518, C); set(15340, y, 11520, C); set(15340, y, 11521, stairs(2)) }
  for (const z of [11518, 11519, 11520]) { set(15340, 81, z, C); set(15340, 82, z, slab('bottom')) }
  set(15340, 81, 11521, stairs(2)); set(15340, 82, 11521, C)
  set(15341, 79, 11517, wall('tall', 'none', 'tall', 'none')); set(15341, 79, 11518, C); set(15341, 79, 11520, C); set(15341, 79, 11521, wall('tall', 'tall', 'tall', 'none')); set(15341, 79, 11522, C)
  set(15341, 80, 11517, wall('tall', 'none', 'short', 'none')); set(15341, 80, 11518, C); set(15341, 80, 11520, C); set(15341, 80, 11521, wall('tall', 'short', 'tall', 'none')); set(15341, 80, 11522, C)
  set(15341, 81, 11517, wall('tall', 'none', 'none', 'none')); for (const z of [11518, 11519, 11520]) set(15341, 81, z, stairs(0)); set(15341, 81, 11521, wall('tall', 'none', 'tall', 'none')); set(15341, 81, 11522, C)
  for (let z = 11518; z <= 11521; z++) set(15341, 82, z, C)
  for (const y of [79, 80, 81]) { set(15342, y, 11517, C); set(15342, y, 11521, C) }
  return { getBlock: (x, y, z) => map.get(`${x},${y},${z}`) ?? AIR }
}

test('a body a float32 hair into a watered column falls to the floor instead of refusing every idle frame', () => {
  for (const allowWater of [false, true]) {
    const physics = createPhysics({ world: outerDoorWorld(), allowWater })
    let s = physics.fromServer({ position: { x: 15342.2998046875, y: 81.82001495361328, z: 11520.7001953125 }, velocity: { x: 0, y: 0, z: 0 }, onGround: false, yaw: 0, pitch: 0, health: 3.87, gameMode: 'survival' })
    for (let i = 0; i < 30; i++) s = physics.step(s, {})
    assert.equal(s.onGround, true)
    assert.ok(Math.abs(s.position.y - 79) < 1e-6)
  }
})

test('the wet-cell test still refuses a body really inside a watered cell', () => {
  const cell = { x: 15341, y: 81, z: 11520 }
  assert.equal(intersectsWetSlab([cell], { x: 15342.2998, y: 80.2, z: 11520.7 }), false)
  assert.equal(intersectsWetSlab([cell], { x: 15342.29, y: 80.2, z: 11520.7 }), true)
  assert.equal(intersectsWetSlab([cell], { x: 15341.5, y: 81, z: 11520.5 }), true)
})

test('an idle frame the model refuses still goes out as a stationary frame at the server position', () => {
  const shared = {}, lines = []
  let at = 1000
  const state = { position: { x: 1, y: 2, z: 3 }, rawServerPosition: { x: 15342.2998, y: 81.82, z: 11520.7 } }
  const frame = stationaryFrame({ state, error: new Error('Entering a waterlogged slab is unsupported'), shared, log: line => lines.push(line), now: () => at })
  assert.deepEqual(frame.position, { x: 15342.2998, y: 81.82, z: 11520.7 })
  assert.deepEqual(frame.delta, { x: 0, y: 0, z: 0 })
  assert.equal(Object.values(frame.controls).every(v => v === false), true)
  assert.equal(frame.physicsState, undefined)
  assert.equal(lines.length, 1)
  at += 5000
  stationaryFrame({ state, error: new Error('again'), shared, log: line => lines.push(line), now: () => at })
  assert.equal(lines.length, 1)
  assert.equal(shared.idleFrameFallback.count, 2)
  const error = new Error('no position')
  assert.throws(() => stationaryFrame({ state: {}, error, shared }), /no position/)
})
