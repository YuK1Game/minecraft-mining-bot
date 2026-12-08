'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { spentPlace, SPENT_MS, SPENT_TRIP_M } = require('../src/modes/gather-spent-place')

// Live 2026-12-08 15:57-16:27 JST: log 0/10 by the house for half an hour, a dozen trees refused in turn.
const feet = { x: 15323.6, y: 88, z: 11483.5 }
const planks = [{ name: 'minecraft:acacia_planks', count: 2 }]

test('a count that stands for SPENT_MS at one place sends the Bot elsewhere, a quarter turn each time', () => {
  const shared = {}
  let t = 1000
  assert.equal(spentPlace(shared, 'log', planks, feet, t), null)
  for (let i = 1; i < 8; i++) assert.equal(spentPlace(shared, 'log', planks, { ...feet, x: feet.x + i * 3 }, t += 60000), null)
  const trip = spentPlace(shared, 'log', planks, feet, t += 60000)
  assert.ok(trip)
  assert.deepEqual(trip.destination, { x: 15323, z: 11483 + SPENT_TRIP_M })
  assert.equal(trip.have, 0)
})

test('a rising count, a long gap or a far walk starts the watch again', () => {
  const shared = {}
  let t = 1000
  spentPlace(shared, 'log', [], feet, t)
  for (let i = 0; i < 7; i++) spentPlace(shared, 'log', [], feet, t += 60000)
  assert.equal(spentPlace(shared, 'log', [{ name: 'minecraft:oak_log', count: 1 }], feet, t += 60000), null)
  assert.equal(spentPlace(shared, 'log', [{ name: 'minecraft:oak_log', count: 1 }], feet, t += SPENT_MS - 1), null)
  assert.equal(spentPlace(shared, 'log', [{ name: 'minecraft:oak_log', count: 1 }], { ...feet, x: feet.x + 100 }, t += 60000), null)
  assert.equal(spentPlace(shared, 'log', [{ name: 'minecraft:oak_log', count: 1 }], feet, t += SPENT_MS + 1), null)
})

test('the gathering own walks round the house (60 m) do not start the watch again', () => {
  const shared = {}
  let t = 1000
  const spots = [{ x: 15324, z: 11523 }, { x: 15382, z: 11532 }, { x: 15275, z: 11481 }, { x: 15309, z: 11498 }]
  assert.equal(spentPlace(shared, 'log', [], { ...spots[0], y: 74 }, t), null)
  let trip = null
  for (let i = 1; i <= 8 && !trip; i++) trip = spentPlace(shared, 'log', [], { ...spots[i % 4], y: 74 }, t += 60000)
  assert.ok(trip)
})
