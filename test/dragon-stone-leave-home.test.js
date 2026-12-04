'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

// Live 2026-12-05 03:42-03:50 JST: surface stone wanted from inside the finished base, thirty NO_BUILD_ROUTE in eight
// minutes. The door comes first, as for trees.
const calls = []
const home = { origin: { x: 0, y: 64, z: 0 } }
let left = false
require.cache[require.resolve('../src/modes/house/house-outdoors')] = { exports: { ...require('../src/modes/house/house-outdoors'), enclosedHome: () => home } }
require.cache[require.resolve('../src/modes/house/leave-home')] = { exports: { leaveHome: async (ctx, house) => { calls.push(['leave', house]); return left } } }
require.cache[require.resolve('../src/modes/dragon-stone-cover')] = { exports: { ...require('../src/modes/dragon-stone-cover'), pickUpStone: async () => { calls.push(['pickup']); return false } } }
const { collect } = require('../src/modes/dragon-supply-gather')

test('cobblestone from inside the enclosed home leaves by the door before any stone is looked for', async () => {
  const ctx = { runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ items: [] }) }, cancelled: () => false, shared: {}, memory: {} }
  await collect(ctx, 'cobblestone')
  assert.deepEqual(calls, [['pickup'], ['leave', home]], 'stopped at the door when it could not leave')
})
