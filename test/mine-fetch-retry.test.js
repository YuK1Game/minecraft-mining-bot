'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { isChecked, markFailed } = require('../src/modes/mining/mine-fetch')

// Live 2026-12-07 20:25-20:28 and 20:45 JST: the same old shaft refused the Bot every fifteen minutes.
test('a mine fetch given up again waits four times longer before the next try', () => {
  let now = 0
  const ctx = { shared: {}, now: () => now }
  const mine = { plan: { id: 'old' } }
  markFailed(ctx, 'k')
  now = 14 * 60000; assert.equal(isChecked(ctx, mine, false, 'k'), true)
  now = 16 * 60000; assert.equal(isChecked(ctx, mine, false, 'k'), false)
  markFailed(ctx, 'k')
  now += 59 * 60000; assert.equal(isChecked(ctx, mine, false, 'k'), true)
  now += 2 * 60000; assert.equal(isChecked(ctx, mine, false, 'k'), false)
  // A plain time saved by the older code still reads as one failure.
  ctx.shared.mineFetchFailed.set('old', 0); now = 10 * 60000
  assert.equal(isChecked(ctx, mine, false, 'old'), true)
})
