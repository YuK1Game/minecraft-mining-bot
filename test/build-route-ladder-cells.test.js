'use strict'
// A dig-and-stack plan never puts the body in a ladder or hatch cell: the body clings there and no step models it
// (live 2026-12-02 17:18 and 18:39 JST: a route up the outside of the Waterguard ended clinging in its open roof hatch).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { planBuildRoute } = require('../src/movement/build-route')

const b = (name, properties = {}, boundingBox = 'block') => ({ known: true, name: `minecraft:${name}`, properties, boundingBox, extra: [] })
test('a plan walks round a ladder cell instead of through it', () => {
  const ladder = { x: 1, z: 0 }
  const getBlock = (x, y, z) => y <= 63 ? b('stone') : x === ladder.x && z === ladder.z && y <= 65 ? b('ladder', { facing_direction: 4 }, 'empty') : b('air', {}, 'empty')
  const target = { x: 2, y: 64, z: 0 }
  const route = planBuildRoute({ getBlock, start: { x: 0, y: 64, z: 0 }, target, done: a => a.x === 2 && a.y === 64 && a.z === 0, blocks: 0 })
  assert.equal(route.ok, true, route.code)
  assert.equal(route.steps.some(s => s.to.x === ladder.x && s.to.z === ladder.z), false)
})
