'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { orderOverdue, ORDER_MS } = require('../src/modes/dragon-build-order')

const order = { resource: 'coal', targetHeld: 9 }
// One look every two seconds for `ms`, as the expedition's timer does. Returns whether the order came due.
function looks (shared, clock, ms, facts) {
  for (let passed = 0; passed < ms; passed += 2000) { clock.at += 2000; if (orderOverdue(shared, order, { now: clock.at, ...facts })) return true }
  return false
}

// Live 2026-12-01 15:55-16:07 JST: eight of the order's ten minutes went on the walk, the pickaxe and a tree; it was
// closed with four minutes at the face. Before: due by the clock, wherever the time went.
test('time on the way, at the table or after wood does not close the mine order', () => {
  const shared = {}, clock = { at: 1e6 }
  assert.equal(looks(shared, clock, 5 * 60000, { held: 0, inMine: false }), false)
  assert.equal(looks(shared, clock, 4 * 60000, { held: 0, inMine: true }), false)
  assert.equal(looks(shared, clock, 8 * 60000, { held: 0, inMine: false }), false, 'seventeen minutes by the clock, four at the face')
  assert.equal(looks(shared, clock, 5 * 60000, { held: 0, inMine: true }), false, 'nine at the face')
  assert.equal(looks(shared, clock, 2 * 60000, { held: 0, inMine: true }), true, 'ten minutes inside with nothing gained')
  assert.equal(shared.dragonBuildOrder, undefined)
})

test('an order that is filling is not closed; one that stops filling is, ten minutes of mining later', () => {
  const shared = {}, clock = { at: 1e6 }
  for (let held = 0; held < 4; held++) assert.equal(looks(shared, clock, 9 * 60000, { held, inMine: true }), false, `held ${held}`)
  assert.equal(looks(shared, clock, 9 * 60000, { held: 4, inMine: true }), false)
  assert.equal(looks(shared, clock, 2 * 60000, { held: 4, inMine: true }), true)
})

test('another order starts its own clock, a long gap between looks is not counted whole, an unknown count changes nothing', () => {
  const shared = {}, clock = { at: 1e6 }
  assert.equal(looks(shared, clock, 9 * 60000, { held: 0, inMine: true }), false)
  assert.equal(orderOverdue(shared, { resource: 'coal', targetHeld: 1 }, { now: clock.at += 2000, held: 0, inMine: true }), false)
  assert.equal(shared.dragonBuildOrder.key, 'coal:1')
  assert.equal(orderOverdue(shared, { resource: 'coal', targetHeld: 1 }, { now: clock.at += 60 * 60000, held: null, inMine: true }), false, 'an hour between two looks counts as three minutes')
  assert.ok(shared.dragonBuildOrder.spent < ORDER_MS)
  assert.equal(shared.dragonBuildOrder.held, 0)
})

// Live 2026-12-01 16:36, 17:05, 17:59 JST: the raw iron for the iron doors was closed three times, and asked for again
// by the build on its next look each time, a walk home and back between.
test('an order for iron, which nothing else fills, is never closed', () => {
  const shared = {}
  for (let at = 0; at <= 3 * 60 * 60000; at += 2000) assert.equal(orderOverdue(shared, { resource: 'raw_iron', targetHeld: 3 }, { now: at, held: 0, inMine: true }), false)
})
