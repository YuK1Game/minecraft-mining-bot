'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { advanceFor } = require('../src/travel/advance-mark')

// Live 2026-12-12 01:30-01:35 JST: "48 m nearer" measured from the feet at every plan moved with the Bot, and on an
// ice sea it walked back and forth until it died. The mark stays put until it is reached.
test('the far-trip mark stays at one distance to the goal until the Bot comes near it', () => {
  const shared = {}, goal = { x: 17944, z: 14488 }
  const from = { x: 16984.5, z: 13022.5 }
  const first = advanceFor(shared, from, goal)
  assert.equal(first, 48)
  const mark = shared.longTravelAdvance.to
  // Walked back 20 m (away from the goal): the plan must still reach the same mark, now 68 m on.
  const back = { x: from.x - 20 * (goal.x - from.x) / Math.hypot(goal.x - from.x, goal.z - from.z), z: from.z - 20 * (goal.z - from.z) / Math.hypot(goal.x - from.x, goal.z - from.z) }
  assert.ok(Math.abs(advanceFor(shared, back, goal) - 68) <= 2)
  assert.equal(shared.longTravelAdvance.to, mark)
  // Within 6 m of the mark: the next one is set 48 m on.
  const near = { x: goal.x - (goal.x - from.x) * (mark + 3) / Math.hypot(goal.x - from.x, goal.z - from.z), z: goal.z - (goal.z - from.z) * (mark + 3) / Math.hypot(goal.x - from.x, goal.z - from.z) }
  assert.equal(advanceFor(shared, near, goal), 48)
  assert.ok(shared.longTravelAdvance.to < mark)
})

test('a new goal or a respawn far behind sets the mark anew', () => {
  const shared = {}
  advanceFor(shared, { x: 0, z: 0 }, { x: 1000, z: 0 })
  assert.equal(advanceFor(shared, { x: 0, z: 0 }, { x: 0, z: 1000 }), 48, 'another goal')
  assert.equal(advanceFor(shared, { x: 0, z: -500 }, { x: 0, z: 1000 }), 48, 'a respawn 500 m behind')
})
