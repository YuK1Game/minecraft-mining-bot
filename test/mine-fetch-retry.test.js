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

// Live 2026-12-08 08:58-09:15 JST: a given-up shaft's 36 feathers kept the arrows waiting on feathers.
test('stock in a room given up is not counted as reachable', () => {
  const { reachableStored, siteKey } = require('../src/modes/mining/mine-fetch')
  let now = 0
  const site = { plan: { id: 'old', shaft: { approach: { x: 0.5, y: 70, z: 0.5 } }, storage: [{ layer: 'upper', pairs: [{ id: 'p', positions: [{ x: 1, y: 2, z: 3 }] }] }] },
    shaft: {}, storage: { pairs: { p: true } } }
  const ctx = { now: () => now, getFeet: () => ({ x: 100, y: 70, z: 100 }), getBlock: () => ({ known: false }), runtime: { raw: () => ({ dimension: 'overworld' }) },
    memory: { early: { mine: { sites: [site] } } },
    shared: { playerChestMemory: { seen: new Map([['1,2,3', [{ name: 'minecraft:feather', count: 36 }]]]) } } }
  assert.equal(reachableStored(ctx, 'feather'), 36)
  markFailed(ctx, siteKey(ctx, site, null))
  assert.equal(reachableStored(ctx, 'feather'), 0)
  now = 16 * 60000
  assert.equal(reachableStored(ctx, 'feather'), 36)
})

// Live 2026-12-08 05:57-23:52 JST: the shaft at (15282, 89, 11543) was given up six times; the wait lived only in the
// session, so each rejoin or death forgot it and the Bot walked back to the same shaft.
test('a site given up is kept on the mine record, so a new session still waits, longer each time', () => {
  const { siteKey } = require('../src/modes/mining/mine-fetch')
  let now = 0
  const mine = { plan: { id: 'old' } }
  const first = { shared: {}, now: () => now }
  markFailed(first, siteKey(first, mine, null), { mine, layer: null })
  assert.deepEqual(mine.fetchGivenUp, { at: 0, times: 1, layer: null })
  const fresh = { shared: {}, now: () => now }
  now = 10 * 60000
  assert.equal(isChecked(fresh, mine, false, 'log-upper', 'upper'), true, 'a new session reads the record')
  now = 16 * 60000
  assert.equal(isChecked(fresh, mine, false, 'log-upper', 'upper'), false)
  markFailed(fresh, siteKey(fresh, mine, null), { mine, layer: null })
  assert.equal(mine.fetchGivenUp.times, 2)
  const third = { shared: {}, now: () => now }
  now += 59 * 60000
  assert.equal(isChecked(third, mine, false, 'log-upper', 'upper'), true, 'the second give-up waits an hour')
})

// Live 2026-12-09 17:00 and 17:37 JST: the saved site is frozen, the trip walks a copy, and the give-up written on the
// copy was gone with the session. The shaft at (15282, 89, 11543) was walked to twice in 37 minutes.
test('a frozen saved site keeps its give-up in the expedition record, and the wait grows across sessions', () => {
  const { siteKey } = require('../src/modes/mining/mine-fetch')
  let now = 0
  const site = Object.freeze({ plan: Object.freeze({ id: 'frozen' }) })
  const memory = { early: { mine: { sites: [site] } } }
  const first = { shared: {}, memory, now: () => now }
  const walked = structuredClone(site)
  markFailed(first, siteKey(first, walked, 'upper'), { mine: walked, layer: 'upper' })
  assert.deepEqual(memory.early.mine.fetchGivenUps.frozen, { at: 0, times: 1, layer: 'upper' })
  // A new session and a new copy of the frozen site.
  const second = { shared: {}, memory, now: () => now }
  const again = structuredClone(site)
  now = 10 * 60000
  assert.equal(isChecked(second, again, false, 'raw_iron-upper', 'upper'), true)
  now = 16 * 60000
  assert.equal(isChecked(second, again, false, 'raw_iron-upper', 'upper'), false)
  markFailed(second, siteKey(second, again, 'upper'), { mine: again, layer: 'upper' })
  assert.equal(memory.early.mine.fetchGivenUps.frozen.times, 2)
  const third = { shared: {}, memory, now: () => now }
  now += 35 * 60000
  assert.equal(isChecked(third, structuredClone(site), false, 'raw_iron-upper', 'upper'), true, 'an hour after the second give-up, not fifteen minutes')
  now += 30 * 60000
  assert.equal(isChecked(third, structuredClone(site), false, 'raw_iron-upper', 'upper'), false)
})
