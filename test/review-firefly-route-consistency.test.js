'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')
const { planCoarseRoute, classify } = require('../src/travel/coarse-route')
const { seekCells } = require('../src/combat/threat-reachability')
const { terrainHazard, knownEmptyFirefly } = require('../src/common/terrain-hazards')
const block = name => ({ known: true, name: `minecraft:${name}`, boundingBox: ['air', 'firefly_bush', 'fire'].includes(name) ? 'empty' : 'block', properties: {}, extra: [] })

test('native movement, coarse travel and enemy reachability agree on air, harmless firefly and real fire', () => {
  for (const [plant, expected] of [['air', true], ['firefly_bush', true], ['fire', false]]) {
    const world = { revision: () => 1, getBlock: (x, y, z) => block(y < 65 || z !== 0 || x < 0 || x > 8 ? 'stone' : x === 3 && y === 65 ? plant : 'air') }
    const navigator = createNavigator({ world })
    const state = { position: { x: 0.5, y: 66.62, z: 0.5 }, rotation: { yaw: -90, pitch: 0 }, gameMode: 'survival' }
    const initial = navigator.physics.fromServer(state), start = { x: 0.5, y: 65, z: 0.5 }, goal = { x: 8.5, y: 65, z: 0.5 }
    assert.equal(navigator.plan(initial, goal, { maxDistance: 12 }).ready, expected, `${plant}: native`)
    assert.equal(planCoarseRoute({ getBlock: world.getBlock, start, goal, arriveM: 0, maxNodes: 500 }).reached, expected, `${plant}: coarse`)
    assert.equal(seekCells(world, start, goal, { maxNodes: 500, maxMs: 1000 }), expected, `${plant}: enemy`)
  }
})

test('the common firefly exemption requires received empty bounds and no secondary layer or collision shape', () => {
  const plant = block('firefly_bush')
  assert.equal(knownEmptyFirefly(plant, []), true)
  for (const changed of [{ ...plant, known: false }, { ...plant, boundingBox: 'block' }, { ...plant, extra: [{ known: false }] }, { ...plant, extra: [{ name: 'minecraft:air' }] }, { ...plant, extra: [{ name: 'minecraft:water' }] }]) {
    assert.equal(knownEmptyFirefly(changed), false)
    assert.notEqual(classify(changed), 'pass')
  }
  assert.equal(knownEmptyFirefly(plant, [[0, 0, 0, 1, 1, 1]]), false)
  for (const name of ['fire', 'soul_fire', 'campfire', 'soul_campfire', 'flowing_lava', 'wither_rose']) assert.equal(terrainHazard(block(name)), true, name)
})
