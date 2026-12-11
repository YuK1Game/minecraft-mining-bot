'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { noteStale, lenient, LENIENT_MS } = require('../src/travel/stale-lenience')

// Live 2026-12-12 02:38-02:45 JST: falling snow threw away every coarse plan; 0 legs in six minutes.
test('two thrown-away plans within 10 s let the next plans read the terrain as it is for 2 min', () => {
  const shared = {}
  noteStale(shared, 1000)
  assert.equal(lenient(shared, 1001), false, 'one change is planned again with the strict check')
  noteStale(shared, 30000)
  assert.equal(lenient(shared, 30001), false, 'two far apart are not the snow')
  noteStale(shared, 35000)
  assert.equal(lenient(shared, 35001), true)
  assert.equal(lenient(shared, 35000 + LENIENT_MS), false)
})
