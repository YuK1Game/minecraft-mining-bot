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

// Live 2026-12-08 05:57 and 06:18 JST: the old shaft given up for raw_iron was tried again at once for feather.
test('a site given up for one item is not tried for another item until its wait ends', () => {
  let now = 0
  const ctx = { shared: {}, now: () => now }
  const mine = { plan: { id: 'old' } }
  const { siteKey } = require('../src/modes/mining/mine-fetch')
  markFailed(ctx, siteKey(ctx, mine, 'upper'))
  now = 5 * 60000
  assert.equal(isChecked(ctx, mine, false, JSON.stringify(['feather', 'old', 'upper']), 'upper'), true)
  assert.equal(isChecked(ctx, mine, false, JSON.stringify(['feather', 'old', 'lower']), 'lower'), false, 'another room of the site is its own place')
  now = 16 * 60000
  assert.equal(isChecked(ctx, mine, false, JSON.stringify(['feather', 'old', 'upper']), 'upper'), false)
})

// Live 2026-12-08 06:09 and 06:44 JST: a site given up on the way to its entrance was tried again for its other room.
test('a site given up outside it waits for all its rooms', () => {
  let now = 0
  const ctx = { shared: {}, now: () => now }
  const mine = { plan: { id: 'far' } }
  const { siteKey } = require('../src/modes/mining/mine-fetch')
  markFailed(ctx, siteKey(ctx, mine, null))
  now = 5 * 60000
  assert.equal(isChecked(ctx, mine, false, 'feather-upper', 'upper'), true)
  assert.equal(isChecked(ctx, mine, false, 'feather-lower', 'lower'), true)
})
