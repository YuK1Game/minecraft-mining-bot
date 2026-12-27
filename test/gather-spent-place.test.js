'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { spentPlace, SPENT_MS, SPENT_TRIP_M } = require('../src/modes/gather-spent-place')

// Live 2026-12-08 15:57-16:27 JST: log 0/10 by the house for half an hour, a dozen trees refused in turn.
const feet = { x: 15323.6, y: 88, z: 11483.5 }
const planks = [{ name: 'minecraft:acacia_planks', count: 2 }]

test('a search can yield to local collection without a false arrival or an assumed pickup', async () => {
  const { collect } = require('../src/modes/dragon-supply-gather')
  const shared = {}, bag = []
  const ctx = { shared, getFeet: () => feet, now: () => SPENT_MS + 1000,
    getBlock: () => ({ known: false }), cancelled: () => false,
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: bag }) } }
  spentPlace(shared, 'flint', bag, feet, 1000)
  let visited = false
  ctx.travelTo = async ({ destination }, { until }) => {
    assert.equal(until(), false)
    ctx.getFeet = () => ({ ...destination, z: destination.z - 12, y: 70 })
    assert.equal(until(), true)
    visited = true
  }
  await collect(ctx, 'flint')
  assert.equal(visited, true)
  assert.deepEqual(bag, [])
})

test('flint received and immediately used for arrows resets a local search, not a failed or remote pickup', () => {
  const { gathered } = require('../src/modes/gather-spent-place')
  const shared = {}
  spentPlace(shared, 'flint', [], feet, 1000)
  gathered(shared, 'flint', 0, 1, feet, SPENT_MS)
  assert.equal(spentPlace(shared, 'flint', [], feet, SPENT_MS + 1000), null)
  gathered(shared, 'flint', 0, 0, feet, SPENT_MS + 2000)
  gathered(shared, 'flint', 0, 1, { ...feet, z: feet.z + 180 }, SPENT_MS + 3000)
  assert.equal(spentPlace(shared, 'flint', [], feet, SPENT_MS * 2)?.have, 0)
})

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

// Live 2026-12-09 04:01, 08:39, 15:45 and 19:34 JST: each need of a log began with eight minutes among the same trees
// round the house.
test('back at a place left as spent the watch runs two minutes; a count that rises there clears the memory', () => {
  const { AGAIN_MS } = require('../src/modes/gather-spent-place')
  const shared = {}
  let t = 1000
  spentPlace(shared, 'log', [], feet, t)
  let first = null
  for (let i = 0; i < 9 && !first; i++) first = spentPlace(shared, 'log', [], feet, t += 60000)
  assert.equal(first.minutes, 8)
  // At the trees 128 m off the count rises; an hour later the Bot is back by the house with no wood.
  const away = { x: first.destination.x + 0.5, y: 70, z: first.destination.z + 0.5 }
  assert.equal(spentPlace(shared, 'log', [{ name: 'minecraft:oak_log', count: 5 }], away, t += 4 * 60000), null)
  t += 60 * 60000
  assert.equal(spentPlace(shared, 'log', [], feet, t), null)
  assert.equal(spentPlace(shared, 'log', [], feet, t += AGAIN_MS - 1000), null)
  const again = spentPlace(shared, 'log', [], feet, t += 2000)
  assert.ok(again, 'the second leave comes after two minutes')
  assert.equal(again.minutes, 2)
  assert.notDeepEqual(again.destination, first.destination, 'another quarter')
  // A trip that did not leave the place is followed by the next quarter two minutes later.
  assert.equal(spentPlace(shared, 'log', [], feet, t += 30000), null)
  assert.ok(spentPlace(shared, 'log', [], feet, t += AGAIN_MS))
  // A log taken by the house: the place gives again, the watch is the long one.
  assert.equal(spentPlace(shared, 'log', [{ name: 'minecraft:oak_log', count: 1 }], feet, t += 30000), null)
  assert.equal(shared.gatherSpent.log.left, undefined)
  for (let i = 0; i < 7; i++) assert.equal(spentPlace(shared, 'log', [{ name: 'minecraft:oak_log', count: 1 }], feet, t += 60000), null)
  assert.ok(spentPlace(shared, 'log', [{ name: 'minecraft:oak_log', count: 1 }], feet, t += 60000))
})

test('a place left more than two hours ago is watched for the full time again', () => {
  const { LEFT_KEEP_MS } = require('../src/modes/gather-spent-place')
  const shared = {}
  let t = 1000
  spentPlace(shared, 'log', [], feet, t)
  for (let i = 0; i < 8; i++) spentPlace(shared, 'log', [], feet, t += 60000)
  assert.ok(shared.gatherSpent.log.left?.length)
  t += LEFT_KEEP_MS + 1000
  assert.equal(spentPlace(shared, 'log', [], feet, t), null)
  assert.equal(spentPlace(shared, 'log', [], feet, t += 3 * 60000), null)
  assert.equal(shared.gatherSpent.log.left, undefined)
})

test('a place left as spent is known as one for two hours, for that material and near there only', () => {
  const { knownSpent, LEFT_KEEP_MS } = require('../src/modes/gather-spent-place')
  const shared = {}, feet = { x: 15340.5, y: 79, z: 11515.5 }
  let now = 1e9
  assert.equal(knownSpent(shared, 'log', feet, now), false)
  spentPlace(shared, 'log', [], feet, now)
  now += SPENT_MS
  assert.ok(spentPlace(shared, 'log', [], feet, now), 'left after eight minutes')
  assert.equal(knownSpent(shared, 'log', feet, now), true)
  assert.equal(knownSpent(shared, 'log', { x: feet.x + 60, y: 79, z: feet.z }, now), true, 'the same place')
  assert.equal(knownSpent(shared, 'log', { x: feet.x + 128, y: 70, z: feet.z }, now), false, 'where the trip leads')
  assert.equal(knownSpent(shared, 'cobblestone', feet, now), false)
  assert.equal(knownSpent(shared, 'log', feet, now + LEFT_KEEP_MS), false)
  assert.equal(knownSpent(shared, 'log', null, now), false)
})
