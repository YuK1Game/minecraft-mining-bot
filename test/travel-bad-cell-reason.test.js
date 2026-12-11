'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { badCellReason } = require('../src/travel/bad-cell-reason')

// Live 2026-12-11 20:41-20:58 JST: nine stops, none for terrain, closed the way north of the house to the mine.
test('only a walk the terrain refused marks its cell bad for the trip', () => {
  for (const reason of ['User movement step ended', 'hot_reload', 'Movement frame guard rejected the proposed input [threat]',
    'user_behavior', 'Server correction replayed through sent input; replan', 'timeout', 'damage', 'LONG_TRAVEL_CANCELLED']) {
    assert.equal(badCellReason('stopped', reason), false, reason)
    assert.equal(badCellReason('failed', reason), false, reason)
  }
  assert.equal(badCellReason('failed', 'No safe route found'), true)
  assert.equal(badCellReason('failed', 'Bounded native movement found no known supported footprint'), true)
  assert.equal(badCellReason('replan_required', 'No safe route found'), false, 'only an ended walk')
})
